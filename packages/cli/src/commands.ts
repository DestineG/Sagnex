import { readFileSync, writeFileSync } from 'node:fs';
import {
  copyEventInputSchema,
  createTaskInputSchema,
  eventPrioritySchema,
  eventStatusSchema,
  updateEventInputSchema,
  updateTaskInputSchema,
  type BackupEnvelope,
  type EventGraph,
  type EventPriority,
  type EventStatus,
  type EventSummary,
  type Label,
  type StateChange,
  type Task,
  type TaskComment
} from '@sagnex/contracts';
import { z } from 'zod';
import type { SagnexClient } from './client.js';
import {
  CliError,
  maskToken,
  type CliConfigFile,
  type ResolvedProfile
} from './config.js';
import { computeDagreLayout, computeReadyTasks, computeTopologicalLayers, shortId } from './graph.js';
import { executePlan } from './planner.js';
import { matchTasks, resolveEvent, resolveTask } from './resolver.js';
import { ApiError } from './transport.js';

export interface CommandOutput<T = unknown> {
  data: T;
  text: string;
  exitCode?: number;
}

const STATUS_BADGE: Record<string, string> = {
  not_started: '[ ]',
  in_progress: '[>]',
  paused: '[||]',
  completed: '[x]',
  creating: 'creating',
  ready: 'ready',
  awaiting_progress: 'awaiting_progress'
};

export function parseSinceDuration(raw: string, nowMs = Date.now()): Date {
  const trimmed = raw.trim();
  const match = /^(\d+)([dhm])$/i.exec(trimmed);
  if (match) {
    const amount = Number(match[1]);
    const unit = match[2]!.toLowerCase();
    const mult = unit === 'd' ? 86_400_000 : unit === 'h' ? 3_600_000 : 60_000;
    return new Date(nowMs - amount * mult);
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed);
  }
  throw new CliError(`无效的 --since 参数 "${raw}"（示例: 7d, 24h, 2026-12-01）`, 1, 'INVALID_SINCE');
}

function formatSoftDependencyError(error: ApiError): CliError {
  const details = error.details as { code?: string; tasks?: Task[] } | undefined;
  if (error.statusCode === 409 && details?.code === 'SOFT_DEPENDENCY_CONFIRMATION' && Array.isArray(details.tasks)) {
    const lines = ['前置任务尚未完成（软依赖拦截），请先完成前置任务或添加 --force 强制开始:'];
    for (const dep of details.tasks) {
      lines.push(`  - [${shortId(dep.id)}] ${dep.title} (${dep.status})`);
    }
    return new CliError(lines.join('\n'), 1, 'SOFT_DEPENDENCY_CONFIRMATION', {
      unmetDependencies: details.tasks.map((t) => ({
        shortId: shortId(t.id),
        id: t.id,
        title: t.title,
        status: t.status
      }))
    });
  }
  return new CliError(error.message, 1, `API_${error.statusCode}`, error.details);
}

export function cmdProfileList(file: CliConfigFile, resolved: ResolvedProfile): CommandOutput {
  const entries = Object.entries(file.profiles).map(([name, cfg]) => ({
    name,
    isDefault: name === file.defaultProfile,
    isActive: name === resolved.name,
    mode: cfg.mode ?? (cfg.sshHost ? 'ssh-tunnel' : cfg.url?.startsWith('https://') ? 'https' : 'http'),
    url: cfg.url ?? null,
    sshHost: cfg.sshHost ?? null,
    remoteUrl: cfg.remoteUrl ?? null,
    caCertPath: cfg.caCertPath ?? null,
    token: maskToken(cfg.token)
  }));
  const lines: string[] = [
    `配置文件: ${resolved.configPath}${resolved.configExists ? '' : ' (不存在)'}`,
    `默认 Profile: ${file.defaultProfile}`
  ];
  if (entries.length === 0) {
    lines.push('暂无已配置的 Profile。');
  } else {
    for (const item of entries) {
      const target = item.mode === 'ssh-tunnel'
        ? `ssh://${item.sshHost} -> ${item.remoteUrl ?? 'http://127.0.0.1:80'}`
        : (item.url ?? '(未配置)');
      const marks = [item.isDefault ? 'default' : '', item.isActive ? 'active' : ''].filter(Boolean).join(', ');
      lines.push(`- ${item.name}${marks ? ` (${marks})` : ''}: [${item.mode}] ${target} | token=${item.token ?? 'none'}`);
    }
  }
  return {
    data: { configPath: resolved.configPath, configExists: resolved.configExists, defaultProfile: file.defaultProfile, profiles: entries },
    text: lines.join('\n')
  };
}

export function cmdProfileShow(resolved: ResolvedProfile): CommandOutput {
  const data = {
    name: resolved.name,
    mode: resolved.mode,
    url: resolved.url || null,
    remoteUrl: resolved.mode === 'ssh-tunnel' ? resolved.remoteUrl : null,
    sshHost: resolved.sshHost ?? null,
    caCertPath: resolved.caCertPath ?? null,
    token: maskToken(resolved.token),
    configPath: resolved.configPath,
    configExists: resolved.configExists
  };
  const lines = [
    `Profile: ${data.name}`,
    `Mode:    ${data.mode}`,
    ...(data.mode === 'ssh-tunnel'
      ? [`SSH:     ${data.sshHost} -> ${data.remoteUrl}`]
      : [`URL:     ${data.url}`]),
    `CA Cert: ${data.caCertPath ?? '(system default)'}`,
    `Token:   ${data.token ?? '(none)'}`,
    `Config:  ${data.configPath}${data.configExists ? '' : ' (not found)'}`
  ];
  return { data, text: lines.join('\n') };
}

export async function cmdDoctor(client: SagnexClient, resolved: ResolvedProfile): Promise<CommandOutput> {
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];

  checks.push({
    name: 'config',
    ok: true,
    detail: `profile=${resolved.name}, mode=${resolved.mode}, target=${resolved.mode === 'ssh-tunnel' ? `${resolved.sshHost} -> ${resolved.remoteUrl}` : resolved.url}`
  });

  try {
    const health = await client.health();
    checks.push({
      name: 'health',
      ok: health.ok === true,
      detail: health.ok ? `服务健康 (${health.name})` : '健康检查返回非 ok'
    });
  } catch (error) {
    checks.push({
      name: 'health',
      ok: false,
      detail: error instanceof Error ? error.message : String(error)
    });
    const text = formatDoctorChecks(checks);
    return { data: { ok: false, checks }, text, exitCode: 1 };
  }

  try {
    const info = await client.dataInfo();
    checks.push({
      name: 'auth',
      ok: true,
      detail: `鉴权通过 (事件 ${info.eventCount}，任务 ${info.taskCount}，标签 ${info.labelCount})`
    });
  } catch (error) {
    checks.push({
      name: 'auth',
      ok: false,
      detail: error instanceof Error ? error.message : String(error)
    });
    const text = formatDoctorChecks(checks);
    return { data: { ok: false, checks }, text, exitCode: 1 };
  }

  try {
    const probe = await client.probeDestructiveGuard();
    const body = probe.json && typeof probe.json === 'object' ? (probe.json as Record<string, unknown>) : undefined;
    const blocked = probe.statusCode === 403 && body?.destructiveBlocked === true;
    const readOnlyBlocked = probe.statusCode === 403 && body?.readOnly === true;
    if (blocked) {
      checks.push({
        name: 'destructive_guard',
        ok: true,
        detail: '服务端硬护栏已生效 (403 destructiveBlocked=true)'
      });
    } else if (readOnlyBlocked) {
      checks.push({
        name: 'destructive_guard',
        ok: true,
        detail: '当前为只读 Token，所有写/破坏性操作均已拦截 (403 readOnly=true)'
      });
    } else {
      checks.push({
        name: 'destructive_guard',
        ok: false,
        detail: `未检测到破坏性端点拦截 (status=${probe.statusCode}, body=${probe.text.slice(0, 120)})`
      });
    }
  } catch (error) {
    checks.push({
      name: 'destructive_guard',
      ok: false,
      detail: error instanceof Error ? error.message : String(error)
    });
  }

  const ok = checks.every((c) => c.ok);
  return {
    data: { ok, checks },
    text: formatDoctorChecks(checks),
    exitCode: ok ? 0 : 1
  };
}

function formatDoctorChecks(checks: Array<{ name: string; ok: boolean; detail: string }>): string {
  return checks.map((c) => `${c.ok ? '[OK]  ' : '[FAIL]'} ${c.name}: ${c.detail}`).join('\n');
}

const PRIORITY_WEIGHT: Record<EventPriority, number> = {
  high: 0,
  medium: 1,
  low: 2
};

function priorityTag(priority: EventPriority | undefined): string {
  if (!priority || priority === 'medium') return '';
  return ` [P:${priority}]`;
}

function compareActiveEvents(a: EventSummary, b: EventSummary): number {
  const statusA = a.status === 'in_progress' ? 0 : 1;
  const statusB = b.status === 'in_progress' ? 0 : 1;
  return (
    statusA - statusB ||
    (PRIORITY_WEIGHT[a.priority ?? 'medium'] ?? 1) - (PRIORITY_WEIGHT[b.priority ?? 'medium'] ?? 1) ||
    b.updatedAt.localeCompare(a.updatedAt) ||
    a.id.localeCompare(b.id)
  );
}

export async function cmdBrief(client: SagnexClient): Promise<CommandOutput> {
  const [fullEvents, activeFocused] = await Promise.all([
    client.listEvents({ archived: false, preview: 'full' }),
    client.listEvents({ active: true, preview: 'focused' })
  ]);

  const latestCommentByTask = new Map<string, { content: string; createdAt: string }>();
  for (const ev of activeFocused) {
    for (const c of ev.previewLatestComments) {
      if (!latestCommentByTask.has(c.taskId)) {
        latestCommentByTask.set(c.taskId, { content: c.content, createdAt: c.createdAt });
      }
    }
  }

  const activeEvents = fullEvents
    .filter((e) => e.status === 'in_progress' || e.status === 'paused')
    .sort(compareActiveEvents);
  const stalledEvents = fullEvents.filter((e) => e.status === 'awaiting_progress');

  const activeTasks: Array<{
    eventShortId: string;
    eventId: string;
    eventTitle: string;
    taskShortId: string;
    taskId: string;
    title: string;
    status: Task['status'];
    statusChangedAt: string;
    latestComment: string | null;
  }> = [];

  const readyQueue: Array<{
    eventShortId: string;
    eventId: string;
    eventTitle: string;
    taskShortId: string;
    taskId: string;
    title: string;
  }> = [];

  for (const event of fullEvents) {
    for (const task of event.previewTasks) {
      if (task.status === 'in_progress' || task.status === 'paused') {
        activeTasks.push({
          eventShortId: shortId(event.id),
          eventId: event.id,
          eventTitle: event.title,
          taskShortId: shortId(task.id),
          taskId: task.id,
          title: task.title,
          status: task.status,
          statusChangedAt: task.statusChangedAt,
          latestComment: latestCommentByTask.get(task.id)?.content ?? null
        });
      }
    }
    if (event.status !== 'completed') {
      const ready = computeReadyTasks(event.previewTasks, event.previewDependencies);
      for (const task of ready) {
        readyQueue.push({
          eventShortId: shortId(event.id),
          eventId: event.id,
          eventTitle: event.title,
          taskShortId: shortId(task.id),
          taskId: task.id,
          title: task.title
        });
      }
    }
  }

  const lines: string[] = [];
  lines.push(`=== 活跃事件 (${activeEvents.length}) ===`);
  if (activeEvents.length === 0) {
    lines.push('  (无)');
  } else {
    for (const ev of activeEvents) {
      const labelStr = ev.labels.length > 0 ? ` [${ev.labels.map((l) => l.name).join(', ')}]` : '';
      lines.push(`  - [${shortId(ev.id)}] ${ev.title}${priorityTag(ev.priority)}${labelStr} (${ev.status}, ${ev.completedTasks}/${ev.totalTasks})`);
    }
  }

  lines.push(`\n=== 进行中 / 暂停中任务 (${activeTasks.length}) ===`);
  if (activeTasks.length === 0) {
    lines.push('  (无)');
  } else {
    for (const item of activeTasks) {
      const badge = STATUS_BADGE[item.status] ?? item.status;
      const commentPart = item.latestComment ? ` | 备注: ${item.latestComment}` : '';
      lines.push(`  - ${badge} [${item.taskShortId}] ${item.title} (${item.eventTitle})${commentPart}`);
    }
  }

  lines.push(`\n=== 可直接开工队列 Ready Queue (${readyQueue.length}) ===`);
  if (readyQueue.length === 0) {
    lines.push('  (无)');
  } else {
    for (const item of readyQueue) {
      lines.push(`  - [ ] [${item.taskShortId}] ${item.title} (${item.eventTitle} [${item.eventShortId}])`);
    }
  }

  if (stalledEvents.length > 0) {
    lines.push(`\n=== 卡滞事件 awaiting_progress (${stalledEvents.length}) ===`);
    for (const ev of stalledEvents) {
      lines.push(`  - [${shortId(ev.id)}] ${ev.title} (${ev.completedTasks}/${ev.totalTasks})`);
    }
  }

  return {
    data: {
      activeEvents: activeEvents.map((e) => ({
        shortId: shortId(e.id),
        id: e.id,
        title: e.title,
        priority: e.priority ?? 'medium',
        status: e.status,
        completedTasks: e.completedTasks,
        totalTasks: e.totalTasks,
        labels: e.labels.map((l) => l.name)
      })),
      activeTasks,
      readyQueue,
      stalledEvents: stalledEvents.map((e) => ({
        shortId: shortId(e.id),
        id: e.id,
        title: e.title,
        completedTasks: e.completedTasks,
        totalTasks: e.totalTasks
      }))
    },
    text: lines.join('\n')
  };
}

export async function cmdList(
  client: SagnexClient,
  options: { all?: boolean; archived?: boolean; status?: string; priority?: string; label?: string; search?: string }
): Promise<CommandOutput> {
  let status: EventStatus | undefined;
  if (options.status) {
    const parsed = eventStatusSchema.safeParse(options.status);
    if (!parsed.success) {
      throw new CliError(`无效的事件状态 "${options.status}"`, 1, 'INVALID_STATUS');
    }
    status = parsed.data;
  }

  let priority: EventPriority | undefined;
  if (options.priority) {
    const parsed = eventPrioritySchema.safeParse(options.priority);
    if (!parsed.success) {
      throw new CliError(`无效的优先级 "${options.priority}"（可选: high, medium, low）`, 1, 'INVALID_PRIORITY');
    }
    priority = parsed.data;
  }

  let labelId: string | undefined;
  if (options.label) {
    const labels = await client.listLabels();
    const lower = options.label.trim().toLocaleLowerCase();
    const match = labels.find(
      (l) => l.id.toLocaleLowerCase() === lower || l.name.trim().toLocaleLowerCase() === lower
    );
    if (!match) {
      throw new CliError(`未找到标签 "${options.label}"`, 1, 'LABEL_NOT_FOUND');
    }
    labelId = match.id;
  }

  const archived = options.all ? undefined : options.archived ? true : false;
  const events = await client.listEvents({
    archived,
    status,
    priority,
    labelId,
    search: options.search
  });

  const lines: string[] = [];
  if (events.length === 0) {
    lines.push('(无匹配事件)');
  } else {
    for (const ev of events) {
      const labelStr = ev.labels.length > 0 ? ` [${ev.labels.map((l) => l.name).join(', ')}]` : '';
      const archStr = ev.archivedAt ? ' [archived]' : '';
      lines.push(`[${shortId(ev.id)}] ${ev.title}${priorityTag(ev.priority)}${labelStr}${archStr} | ${ev.status} | ${ev.completedTasks}/${ev.totalTasks}`);
    }
  }

  return { data: events, text: lines.join('\n') };
}

export async function cmdShow(client: SagnexClient, eventQuery: string): Promise<CommandOutput> {
  const summary = await resolveEvent(client, eventQuery);
  const graph: EventGraph = await client.getEvent(summary.id);

  // Fetch latest comment for active/paused tasks (bounded concurrency)
  const focusTasks = graph.tasks.filter((t) => t.status === 'in_progress' || t.status === 'paused').slice(0, 12);
  const commentsEntries = await Promise.all(
    focusTasks.map(async (t) => {
      const comments = await client.listTaskComments(t.id);
      return [t.id, comments[0] ?? null] as const;
    })
  );
  const latestCommentByTask = new Map<string, TaskComment | null>(commentsEntries);

  const layers = computeTopologicalLayers(graph.tasks, graph.dependencies);
  const readySet = new Set(computeReadyTasks(graph.tasks, graph.dependencies).map((t) => t.id));
  const taskMap = new Map(graph.tasks.map((t) => [t.id, t]));

  const lines: string[] = [];
  const labelStr = graph.labels.length > 0 ? ` [${graph.labels.map((l) => l.name).join(', ')}]` : '';
  lines.push(`${graph.title}${priorityTag(graph.priority)}${labelStr} [${shortId(graph.id)}]`);
  lines.push(`状态: ${graph.status} | 进度: ${graph.completedTasks}/${graph.totalTasks}${graph.priority && graph.priority !== 'medium' ? ` | 优先级: ${graph.priority}` : ''}${graph.archivedAt ? ' | 已归档' : ''}`);
  if (graph.description) {
    lines.push(`描述: ${graph.description}`);
  }

  lines.push('\n任务拓扑:');
  if (layers.length === 0) {
    lines.push('  (暂无任务)');
  } else {
    layers.forEach((layerTasks, idx) => {
      lines.push(`  L${idx}:`);
      for (const task of layerTasks) {
        const badge = STATUS_BADGE[task.status] ?? task.status;
        const readyTag = readySet.has(task.id) ? ' *ready*' : '';
        const latest = latestCommentByTask.get(task.id);
        const commentPart = latest ? ` | 评论: ${latest.content}` : '';
        lines.push(`    ${badge} [${shortId(task.id)}] ${task.title}${readyTag}${commentPart}`);
      }
    });
  }

  if (graph.dependencies.length > 0) {
    lines.push('\n依赖关系:');
    for (const edge of graph.dependencies) {
      const src = taskMap.get(edge.sourceTaskId);
      const dst = taskMap.get(edge.targetTaskId);
      if (src && dst) {
        lines.push(`  [${shortId(src.id)}] ${src.title} -> [${shortId(dst.id)}] ${dst.title}`);
      }
    }
  }

  return {
    data: {
      event: graph,
      layers: layers.map((group, idx) => ({
        layer: idx,
        tasks: group.map((t) => ({
          shortId: shortId(t.id),
          id: t.id,
          title: t.title,
          status: t.status,
          ready: readySet.has(t.id),
          latestComment: latestCommentByTask.get(t.id)?.content ?? null
        }))
      }))
    },
    text: lines.join('\n')
  };
}

export async function cmdPlan(
  client: SagnexClient,
  options: { file?: string; stdinText?: string; dryRun?: boolean }
): Promise<CommandOutput> {
  let rawText: string;
  if (options.file) {
    try {
      rawText = readFileSync(options.file, 'utf8');
    } catch (error) {
      throw new CliError(
        `无法读取 Plan 文件 "${options.file}": ${error instanceof Error ? error.message : String(error)}`,
        1,
        'PLAN_READ_ERROR'
      );
    }
  } else if (options.stdinText !== undefined) {
    rawText = options.stdinText;
  } else {
    throw new CliError('请通过 --file <path> 或标准输入提供 Plan JSON', 1, 'PLAN_INPUT_REQUIRED');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (error) {
    throw new CliError(
      `Plan JSON 解析失败: ${error instanceof Error ? error.message : String(error)}`,
      1,
      'PLAN_JSON_ERROR'
    );
  }

  const result = await executePlan(client, parsedJson, { dryRun: options.dryRun });
  const lines: string[] = [];
  if (result.dryRun) {
    lines.push(`[DRY-RUN] 计划校验通过: ${result.plan.title}`);
    if (result.plan.labels.length > 0) {
      lines.push(`标签: ${result.plan.labels.map((l) => l.name).join(', ')}`);
    }
    lines.push(`任务 (${result.plan.tasks.length}):`);
    for (const t of result.plan.tasks) {
      lines.push(`  - (${t.key}) ${t.title} @ (${t.positionX}, ${t.positionY})`);
    }
    if (result.plan.edges.length > 0) {
      lines.push(`依赖 (${result.plan.edges.length}):`);
      for (const [from, to] of result.plan.edges) {
        lines.push(`  - ${from} -> ${to}`);
      }
    }
  } else {
    const ev = result.event!;
    lines.push(`已创建事件: ${ev.title} [${shortId(ev.id)}]`);
    lines.push(`任务: ${result.tasks?.length ?? 0} 个，依赖: ${result.dependencies?.length ?? 0} 条`);
    for (const item of result.tasks ?? []) {
      lines.push(`  - (${item.key}) [${shortId(item.task.id)}] ${item.task.title} @ (${item.task.positionX}, ${item.task.positionY})`);
    }
  }

  return { data: result, text: lines.join('\n') };
}

export async function cmdStart(
  client: SagnexClient,
  taskQuery: string,
  options: { comment?: string; force?: boolean; eventQuery?: string }
): Promise<CommandOutput> {
  const match = await resolveTask(client, taskQuery, { eventQuery: options.eventQuery });
  try {
    const res = await client.transitionTask(match.task.id, {
      toStatus: 'in_progress',
      confirmSoftDependencies: Boolean(options.force),
      comment: options.comment ?? ''
    });
    return {
      data: res,
      text: `已开始任务 [${shortId(res.task.id)}] ${res.task.title} (${match.event.title})`
    };
  } catch (error) {
    if (error instanceof ApiError) throw formatSoftDependencyError(error);
    throw error;
  }
}

export async function cmdPause(
  client: SagnexClient,
  taskQuery: string,
  options: { comment?: string; eventQuery?: string }
): Promise<CommandOutput> {
  const match = await resolveTask(client, taskQuery, { eventQuery: options.eventQuery });
  try {
    const res = await client.transitionTask(match.task.id, {
      toStatus: 'paused',
      confirmSoftDependencies: false,
      comment: options.comment ?? ''
    });
    return {
      data: res,
      text: `已暂停任务 [${shortId(res.task.id)}] ${res.task.title} (${match.event.title})`
    };
  } catch (error) {
    if (error instanceof ApiError) throw formatSoftDependencyError(error);
    throw error;
  }
}

export async function cmdDone(
  client: SagnexClient,
  taskQuery: string,
  options: { comment?: string; fromNotStarted?: boolean; force?: boolean; eventQuery?: string }
): Promise<CommandOutput> {
  const match = await resolveTask(client, taskQuery, { eventQuery: options.eventQuery });
  if (match.task.status === 'not_started') {
    if (!options.fromNotStarted) {
      throw new CliError(
        `任务 [${shortId(match.task.id)}] "${match.task.title}" 当前为 not_started，Sagnex 状态机不允许直接跳到 completed。请先执行 start，或传入 --from-not-started 自动两步完成。`,
        1,
        'TRANSITION_REQUIRES_START',
        { taskId: match.task.id, currentStatus: match.task.status }
      );
    }
    try {
      await client.transitionTask(match.task.id, {
        toStatus: 'in_progress',
        confirmSoftDependencies: Boolean(options.force),
        comment: ''
      });
    } catch (error) {
      if (error instanceof ApiError) throw formatSoftDependencyError(error);
      throw error;
    }
  }

  try {
    const res = await client.transitionTask(match.task.id, {
      toStatus: 'completed',
      confirmSoftDependencies: Boolean(options.force),
      comment: options.comment ?? ''
    });
    return {
      data: res,
      text: `已完成任务 [${shortId(res.task.id)}] ${res.task.title} (${match.event.title})`
    };
  } catch (error) {
    if (error instanceof ApiError) throw formatSoftDependencyError(error);
    throw error;
  }
}

export async function cmdComment(
  client: SagnexClient,
  taskQuery: string,
  content: string,
  options: { eventQuery?: string }
): Promise<CommandOutput> {
  const match = await resolveTask(client, taskQuery, { eventQuery: options.eventQuery });
  const comment = await client.createTaskComment(match.task.id, { content });
  return {
    data: { task: match.task, comment },
    text: `已为任务 [${shortId(match.task.id)}] ${match.task.title} 添加评论: ${comment.content}`
  };
}

export async function cmdHistory(
  client: SagnexClient,
  taskQuery: string,
  options: { eventQuery?: string }
): Promise<CommandOutput> {
  const match = await resolveTask(client, taskQuery, { eventQuery: options.eventQuery, includeArchived: true });
  const [history, comments] = await Promise.all([
    client.getTaskHistory(match.task.id),
    client.listTaskComments(match.task.id)
  ]);

  const lines: string[] = [
    `任务: [${shortId(match.task.id)}] ${match.task.title} (${match.task.status}) — 事件: ${match.event.title}`,
    `\n状态历史 (${history.length}):`
  ];
  if (history.length === 0) {
    lines.push('  (无)');
  } else {
    for (const h of history) {
      lines.push(`  - ${h.changedAt} | ${h.fromStatus} -> ${h.toStatus}${h.comment ? ` | ${h.comment}` : ''}`);
    }
  }
  lines.push(`\n评论 (${comments.length}):`);
  if (comments.length === 0) {
    lines.push('  (无)');
  } else {
    for (const c of comments) {
      lines.push(`  - ${c.createdAt} | ${c.content}`);
    }
  }

  return {
    data: { task: match.task, event: { id: match.event.id, title: match.event.title }, history, comments },
    text: lines.join('\n')
  };
}

export async function cmdArchive(client: SagnexClient, eventQuery: string): Promise<CommandOutput> {
  const ev = await resolveEvent(client, eventQuery, { archived: false });
  const updated = await client.archiveEvent(ev.id);
  return {
    data: updated,
    text: `已归档事件 [${shortId(updated.id)}] ${updated.title}`
  };
}

export async function cmdRestore(client: SagnexClient, eventQuery: string): Promise<CommandOutput> {
  const ev = await resolveEvent(client, eventQuery, { archived: true });
  const updated = await client.restoreEvent(ev.id);
  return {
    data: updated,
    text: `已恢复事件 [${shortId(updated.id)}] ${updated.title}`
  };
}

export async function cmdLabelList(client: SagnexClient): Promise<CommandOutput> {
  const labels = await client.listLabels();
  const lines = labels.length === 0
    ? ['(暂无标签)']
    : labels.map((l) => `[${shortId(l.id)}] ${l.name} (${l.color}, icon=${l.icon}, used=${l.usageCount})`);
  return { data: labels, text: lines.join('\n') };
}

export async function cmdLabelCreate(
  client: SagnexClient,
  name: string,
  options: { color?: string; icon?: string }
): Promise<CommandOutput> {
  const label: Label = await client.createLabel({
    name,
    color: options.color ?? '#28748f',
    icon: (options.icon ?? 'tag') as Label['icon']
  });
  return {
    data: label,
    text: `已创建标签 [${shortId(label.id)}] ${label.name} (${label.color}, icon=${label.icon})`
  };
}

export async function cmdBackupExport(
  client: SagnexClient,
  options: { outputPath?: string }
): Promise<CommandOutput> {
  const backup: BackupEnvelope = await client.exportBackup();
  const serialized = JSON.stringify(backup, null, 2);
  if (options.outputPath) {
    writeFileSync(options.outputPath, serialized, 'utf8');
    return {
      data: {
        outputPath: options.outputPath,
        exportedAt: backup.exportedAt,
        events: backup.events.length,
        tasks: backup.tasks.length,
        labels: backup.labels.length
      },
      text: `已导出备份到 ${options.outputPath} (事件 ${backup.events.length}，任务 ${backup.tasks.length}，标签 ${backup.labels.length})`
    };
  }
  return {
    data: backup,
    text: serialized
  };
}

export async function cmdDigest(
  client: SagnexClient,
  options: { since?: string; nowMs?: number }
): Promise<CommandOutput> {
  const sinceRaw = options.since ?? '7d';
  const sinceDate = parseSinceDuration(sinceRaw, options.nowMs);
  const sinceMs = sinceDate.getTime();
  const snapshot = await client.exportBackup();

  const eventMap = new Map(snapshot.events.map((e) => [e.id, e]));
  const taskMap = new Map(snapshot.tasks.map((t) => [t.id, t]));

  const recentChanges = snapshot.stateChanges
    .filter((c) => Date.parse(c.changedAt) >= sinceMs)
    .sort((a, b) => b.changedAt.localeCompare(a.changedAt));

  const recentComments = snapshot.taskComments
    .filter((c) => Date.parse(c.createdAt) >= sinceMs)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const grouped = new Map<
    string,
    {
      eventId: string;
      eventTitle: string;
      changes: Array<{ change: StateChange; taskTitle: string; taskShortId: string }>;
      comments: Array<{ comment: TaskComment; taskTitle: string; taskShortId: string }>;
    }
  >();

  const ensureGroup = (eventId: string) => {
    let group = grouped.get(eventId);
    if (!group) {
      group = {
        eventId,
        eventTitle: eventMap.get(eventId)?.title ?? eventId,
        changes: [],
        comments: []
      };
      grouped.set(eventId, group);
    }
    return group;
  };

  for (const change of recentChanges) {
    const task = taskMap.get(change.taskId);
    if (!task) continue;
    ensureGroup(task.eventId).changes.push({
      change,
      taskTitle: task.title,
      taskShortId: shortId(task.id)
    });
  }
  for (const comment of recentComments) {
    const task = taskMap.get(comment.taskId);
    if (!task) continue;
    ensureGroup(task.eventId).comments.push({
      comment,
      taskTitle: task.title,
      taskShortId: shortId(task.id)
    });
  }

  const completedCount = recentChanges.filter((c) => c.toStatus === 'completed').length;
  const startedCount = recentChanges.filter((c) => c.toStatus === 'in_progress').length;
  const pausedCount = recentChanges.filter((c) => c.toStatus === 'paused').length;

  const lines: string[] = [
    `=== Sagnex 复盘摘要 (since ${sinceDate.toISOString()}) ===`,
    `状态变更: ${recentChanges.length} 次 (完成 ${completedCount} / 开始 ${startedCount} / 暂停 ${pausedCount}) | 新增评论: ${recentComments.length} 条`
  ];

  if (grouped.size === 0) {
    lines.push('\n该时间段内无状态变更或评论记录。');
  } else {
    for (const group of grouped.values()) {
      lines.push(`\n[${shortId(group.eventId)}] ${group.eventTitle}`);
      for (const item of group.changes) {
        const c = item.change;
        lines.push(`  - [${item.taskShortId}] ${item.taskTitle}: ${c.fromStatus} -> ${c.toStatus} (${c.changedAt})${c.comment ? ` | ${c.comment}` : ''}`);
      }
      for (const item of group.comments) {
        const c = item.comment;
        lines.push(`  - 评论 [${item.taskShortId}] ${item.taskTitle} (${c.createdAt}): ${c.content}`);
      }
    }
  }

  return {
    data: {
      since: sinceDate.toISOString(),
      summary: {
        totalChanges: recentChanges.length,
        completedCount,
        startedCount,
        pausedCount,
        totalComments: recentComments.length
      },
      byEvent: Array.from(grouped.values()).map((g) => ({
        eventShortId: shortId(g.eventId),
        eventId: g.eventId,
        eventTitle: g.eventTitle,
        changes: g.changes.map((x) => ({
          taskShortId: x.taskShortId,
          taskId: x.change.taskId,
          taskTitle: x.taskTitle,
          fromStatus: x.change.fromStatus,
          toStatus: x.change.toStatus,
          comment: x.change.comment,
          changedAt: x.change.changedAt
        })),
        comments: g.comments.map((x) => ({
          taskShortId: x.taskShortId,
          taskId: x.comment.taskId,
          taskTitle: x.taskTitle,
          content: x.comment.content,
          createdAt: x.comment.createdAt
        }))
      }))
    },
    text: lines.join('\n')
  };
}

export async function cmdSearch(
  client: SagnexClient,
  query: string,
  options: { deep?: boolean }
): Promise<CommandOutput> {
  if (!options.deep) {
    const events: EventSummary[] = await client.listEvents({ search: query });
    const lines = events.length === 0
      ? [`未找到匹配 "${query}" 的事件（可尝试 --deep 进行跨任务/评论全文搜索）`]
      : events.map((e) => `[${shortId(e.id)}] ${e.title} (${e.status}, ${e.completedTasks}/${e.totalTasks})`);
    return { data: { deep: false, query, events }, text: lines.join('\n') };
  }

  const lower = query.trim().toLocaleLowerCase();
  const snapshot = await client.exportBackup();
  const eventMap = new Map(snapshot.events.map((e) => [e.id, e]));
  const taskMap = new Map(snapshot.tasks.map((t) => [t.id, t]));

  const matchedEvents = snapshot.events.filter(
    (e) => e.title.toLocaleLowerCase().includes(lower) || e.description.toLocaleLowerCase().includes(lower)
  );
  const matchedTasks = snapshot.tasks.filter(
    (t) => t.title.toLocaleLowerCase().includes(lower) || t.description.toLocaleLowerCase().includes(lower)
  );
  const matchedComments = snapshot.taskComments.filter((c) => c.content.toLocaleLowerCase().includes(lower));
  const matchedChanges = snapshot.stateChanges.filter((c) => (c.comment ?? '').toLocaleLowerCase().includes(lower));

  const lines: string[] = [`=== 深度搜索 "${query}" ===`];
  lines.push(`事件命中 (${matchedEvents.length}):`);
  for (const e of matchedEvents) {
    lines.push(`  - [${shortId(e.id)}] ${e.title}`);
  }
  lines.push(`任务命中 (${matchedTasks.length}):`);
  for (const t of matchedTasks) {
    lines.push(`  - [${shortId(t.id)}] ${t.title} (${t.status}) — ${eventMap.get(t.eventId)?.title ?? t.eventId}`);
  }
  lines.push(`评论命中 (${matchedComments.length}):`);
  for (const c of matchedComments) {
    const t = taskMap.get(c.taskId);
    lines.push(`  - [${shortId(c.taskId)}] ${t?.title ?? c.taskId}: ${c.content}`);
  }
  lines.push(`状态备注命中 (${matchedChanges.length}):`);
  for (const c of matchedChanges) {
    const t = taskMap.get(c.taskId);
    lines.push(`  - [${shortId(c.taskId)}] ${t?.title ?? c.taskId} (${c.fromStatus}->${c.toStatus}): ${c.comment}`);
  }

  return {
    data: {
      deep: true,
      query,
      events: matchedEvents.map((e) => ({ shortId: shortId(e.id), id: e.id, title: e.title })),
      tasks: matchedTasks.map((t) => ({
        shortId: shortId(t.id),
        id: t.id,
        title: t.title,
        status: t.status,
        eventId: t.eventId,
        eventTitle: eventMap.get(t.eventId)?.title ?? ''
      })),
      comments: matchedComments.map((c) => ({
        id: c.id,
        taskId: c.taskId,
        taskTitle: taskMap.get(c.taskId)?.title ?? '',
        content: c.content,
        createdAt: c.createdAt
      })),
      stateChanges: matchedChanges.map((c) => ({
        id: c.id,
        taskId: c.taskId,
        taskTitle: taskMap.get(c.taskId)?.title ?? '',
        fromStatus: c.fromStatus,
        toStatus: c.toStatus,
        comment: c.comment,
        changedAt: c.changedAt
      }))
    },
    text: lines.join('\n')
  };
}

export async function cmdEventEdit(
  client: SagnexClient,
  eventQuery: string,
  options: { title?: string; description?: string; priority?: string; labels?: string[] }
): Promise<CommandOutput> {
  if (
    options.title === undefined &&
    options.description === undefined &&
    options.priority === undefined &&
    options.labels === undefined
  ) {
    throw new CliError('至少需要提供 --title、--desc、--priority 或 --labels 之一', 2, 'INVALID_ARGS');
  }

  let priority: EventPriority | undefined;
  if (options.priority !== undefined) {
    const parsedPriority = eventPrioritySchema.safeParse(options.priority);
    if (!parsedPriority.success) {
      throw new CliError(`无效的优先级 "${options.priority}"（可选: high, medium, low）`, 2, 'INVALID_PRIORITY');
    }
    priority = parsedPriority.data;
  }

  let labelIds: string[] | undefined;
  if (options.labels !== undefined) {
    const existingLabels = await client.listLabels();
    const seen = new Set<string>();
    const resolvedIds: string[] = [];
    for (const ref of options.labels) {
      const lower = ref.trim().toLocaleLowerCase();
      if (!lower) continue;
      const match = existingLabels.find(
        (l) => l.id.toLocaleLowerCase() === lower || l.name.trim().toLocaleLowerCase() === lower
      );
      if (!match) {
        throw new CliError(
          `未找到标签 "${ref}"，请先通过 "sagnex label create" 创建或检查名称`,
          1,
          'LABEL_NOT_FOUND',
          { label: ref, available: existingLabels.map((l) => l.name) }
        );
      }
      if (!seen.has(match.id)) {
        seen.add(match.id);
        resolvedIds.push(match.id);
      }
    }
    labelIds = resolvedIds;
  }

  const parsed = updateEventInputSchema.safeParse({
    ...(options.title !== undefined ? { title: options.title } : {}),
    ...(options.description !== undefined ? { description: options.description } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(labelIds !== undefined ? { labelIds } : {})
  });
  if (!parsed.success) {
    throw new CliError('事件更新参数无效', 1, 'INVALID_EVENT_INPUT', parsed.error.issues);
  }
  const ev = await resolveEvent(client, eventQuery, { archived: false });
  const updated = await client.updateEvent(ev.id, parsed.data);
  const labelPart = updated.labels.length > 0 ? ` [${updated.labels.map((l) => l.name).join(', ')}]` : '';
  return {
    data: updated,
    text: `已更新事件 [${shortId(updated.id)}] ${updated.title}${priorityTag(updated.priority)}${labelPart}`
  };
}

export async function cmdEventCopy(
  client: SagnexClient,
  eventQuery: string,
  newTitle: string,
  options: { mode?: string } = {}
): Promise<CommandOutput> {
  const parsed = copyEventInputSchema.safeParse({
    title: newTitle,
    mode: options.mode ?? 'deep'
  });
  if (!parsed.success) {
    throw new CliError('事件复制参数无效（--mode 仅支持 shallow 或 deep）', 2, 'INVALID_ARGS', parsed.error.issues);
  }
  const source = await resolveEvent(client, eventQuery);
  const copied = await client.copyEvent(source.id, parsed.data);
  return {
    data: copied,
    text: `已复制事件 [${shortId(source.id)}] ${source.title} -> [${shortId(copied.id)}] ${copied.title} (mode=${parsed.data.mode}, 任务 ${copied.tasks.length}，依赖 ${copied.dependencies.length})`
  };
}

export async function cmdTaskAdd(
  client: SagnexClient,
  eventQuery: string,
  title: string,
  options: { description?: string; x?: number; y?: number } = {}
): Promise<CommandOutput> {
  const ev = await resolveEvent(client, eventQuery, { archived: false });
  const parsed = createTaskInputSchema.safeParse({
    title,
    description: options.description ?? '',
    positionX: options.x ?? 80,
    positionY: options.y ?? 80
  });
  if (!parsed.success) {
    throw new CliError('任务参数无效', 1, 'INVALID_TASK_INPUT', parsed.error.issues);
  }
  const task = await client.createTask(ev.id, parsed.data);
  return {
    data: { event: { shortId: shortId(ev.id), id: ev.id, title: ev.title }, task },
    text: `已在事件 [${shortId(ev.id)}] ${ev.title} 创建任务 [${shortId(task.id)}] ${task.title} @ (${task.positionX}, ${task.positionY})`
  };
}

export async function cmdTaskEdit(
  client: SagnexClient,
  taskQuery: string,
  options: { title?: string; description?: string; eventQuery?: string }
): Promise<CommandOutput> {
  if (options.title === undefined && options.description === undefined) {
    throw new CliError('至少需要提供 --title 或 --desc 之一', 2, 'INVALID_ARGS');
  }
  const parsed = updateTaskInputSchema.safeParse({
    ...(options.title !== undefined ? { title: options.title } : {}),
    ...(options.description !== undefined ? { description: options.description } : {})
  });
  if (!parsed.success) {
    throw new CliError('任务更新参数无效', 1, 'INVALID_TASK_INPUT', parsed.error.issues);
  }
  const match = await resolveTask(client, taskQuery, { eventQuery: options.eventQuery });
  const updated = await client.updateTask(match.task.id, parsed.data);
  return {
    data: { event: { shortId: shortId(match.event.id), id: match.event.id, title: match.event.title }, task: updated },
    text: `已更新任务 [${shortId(updated.id)}] ${updated.title} (${match.event.title})`
  };
}

export async function cmdTaskDelete(
  client: SagnexClient,
  taskQuery: string,
  options: { eventQuery?: string } = {}
): Promise<CommandOutput> {
  const match = await resolveTask(client, taskQuery, { eventQuery: options.eventQuery });
  await client.deleteTask(match.task.id);
  const deleted = {
    shortId: shortId(match.task.id),
    id: match.task.id,
    title: match.task.title,
    status: match.task.status,
    eventShortId: shortId(match.event.id),
    eventId: match.event.id,
    eventTitle: match.event.title
  };
  return {
    data: { deleted },
    text: `已删除任务 [${deleted.shortId}] ${deleted.title} (${deleted.eventTitle} [${deleted.eventShortId}])`
  };
}

export async function cmdDepAdd(
  client: SagnexClient,
  eventQuery: string,
  sourceQuery: string,
  targetQuery: string
): Promise<CommandOutput> {
  const summary = await resolveEvent(client, eventQuery, { archived: false });
  const graph = await client.getEvent(summary.id);
  const entries = graph.tasks.map((task) => ({ task, event: summary }));
  const source = matchTasks(entries, sourceQuery).task;
  const target = matchTasks(entries, targetQuery).task;
  const dependency = await client.createDependency(graph.id, {
    sourceTaskId: source.id,
    targetTaskId: target.id
  });
  return {
    data: {
      event: { shortId: shortId(graph.id), id: graph.id, title: graph.title },
      dependency,
      source: { shortId: shortId(source.id), id: source.id, title: source.title },
      target: { shortId: shortId(target.id), id: target.id, title: target.title }
    },
    text: `已添加依赖 [${shortId(dependency.id)}]: [${shortId(source.id)}] ${source.title} -> [${shortId(target.id)}] ${target.title}`
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function cmdDepRm(
  client: SagnexClient,
  firstArg: string,
  sourceQuery?: string,
  targetQuery?: string
): Promise<CommandOutput> {
  if (!sourceQuery && !targetQuery) {
    if (!UUID_RE.test(firstArg.trim())) {
      throw new CliError('用法: sagnex dep rm <event> <source-task> <target-task> 或 sagnex dep rm <dependency-uuid>', 2, 'INVALID_ARGS');
    }
    const id = firstArg.trim();
    await client.deleteDependency(id);
    return {
      data: { deletedDependencyId: id },
      text: `已删除依赖 [${shortId(id)}] (${id})`
    };
  }
  if (!sourceQuery || !targetQuery) {
    throw new CliError('用法: sagnex dep rm <event> <source-task> <target-task>', 2, 'INVALID_ARGS');
  }
  const summary = await resolveEvent(client, firstArg, { archived: false });
  const graph = await client.getEvent(summary.id);
  const entries = graph.tasks.map((task) => ({ task, event: summary }));
  const source = matchTasks(entries, sourceQuery).task;
  const target = matchTasks(entries, targetQuery).task;
  const dep = graph.dependencies.find(
    (d) => d.sourceTaskId === source.id && d.targetTaskId === target.id
  );
  if (!dep) {
    throw new CliError(
      `未找到依赖边: [${shortId(source.id)}] ${source.title} -> [${shortId(target.id)}] ${target.title}`,
      1,
      'DEPENDENCY_NOT_FOUND'
    );
  }
  await client.deleteDependency(dep.id);
  return {
    data: {
      deletedDependencyId: dep.id,
      eventId: graph.id,
      source: { shortId: shortId(source.id), id: source.id, title: source.title },
      target: { shortId: shortId(target.id), id: target.id, title: target.title }
    },
    text: `已删除依赖 [${shortId(dep.id)}]: [${shortId(source.id)}] ${source.title} -> [${shortId(target.id)}] ${target.title}`
  };
}

const layoutFileSchema = z.object({
  positions: z.array(
    z.object({
      taskId: z.string().trim().min(1),
      positionX: z.number().finite(),
      positionY: z.number().finite()
    })
  ).min(1)
});

export async function cmdLayout(
  client: SagnexClient,
  eventQuery: string,
  options: { file?: string } = {}
): Promise<CommandOutput> {
  const summary = await resolveEvent(client, eventQuery, { archived: false });
  const graph = await client.getEvent(summary.id);

  if (options.file) {
    let rawText: string;
    try {
      rawText = readFileSync(options.file, 'utf8');
    } catch (error) {
      throw new CliError(
        `无法读取布局文件 "${options.file}": ${error instanceof Error ? error.message : String(error)}`,
        1,
        'LAYOUT_READ_ERROR'
      );
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch (error) {
      throw new CliError(
        `布局文件 JSON 解析失败: ${error instanceof Error ? error.message : String(error)}`,
        1,
        'LAYOUT_JSON_ERROR'
      );
    }
    const parsed = layoutFileSchema.safeParse(parsedJson);
    if (!parsed.success) {
      throw new CliError('布局文件格式无效，需要 { positions: [{ taskId, positionX, positionY }] }', 1, 'LAYOUT_INVALID', parsed.error.issues);
    }
    const entries = graph.tasks.map((task) => ({ task, event: summary }));
    const resolvedPositions = parsed.data.positions.map((item) => {
      const matched = matchTasks(entries, item.taskId).task;
      return {
        taskId: matched.id,
        positionX: item.positionX,
        positionY: item.positionY
      };
    });
    await client.updateLayout(graph.id, { positions: resolvedPositions });
    return {
      data: {
        mode: 'file',
        event: { shortId: shortId(graph.id), id: graph.id, title: graph.title },
        updatedCount: resolvedPositions.length,
        positions: resolvedPositions
      },
      text: `已按布局文件更新事件 [${shortId(graph.id)}] ${graph.title} 的 ${resolvedPositions.length} 个任务坐标`
    };
  }

  if (graph.tasks.length === 0) {
    return {
      data: {
        mode: 'auto',
        event: { shortId: shortId(graph.id), id: graph.id, title: graph.title },
        updatedCount: 0,
        positions: []
      },
      text: `事件 [${shortId(graph.id)}] ${graph.title} 暂无任务，无需重排`
    };
  }

  const posMap = computeDagreLayout(
    graph.tasks.map((t) => t.id),
    graph.dependencies.map((d) => [d.sourceTaskId, d.targetTaskId] as const)
  );
  const positions = graph.tasks.map((t) => {
    const pos = posMap.get(t.id) ?? { x: 80, y: 80 };
    return { taskId: t.id, positionX: pos.x, positionY: pos.y };
  });
  await client.updateLayout(graph.id, { positions });
  return {
    data: {
      mode: 'auto',
      event: { shortId: shortId(graph.id), id: graph.id, title: graph.title },
      updatedCount: positions.length,
      positions
    },
    text: `已使用 Dagre 自动重排事件 [${shortId(graph.id)}] ${graph.title} 的 ${positions.length} 个任务`
  };
}
