import {
  createEventInputSchema,
  createTaskInputSchema,
  eventPrioritySchema,
  type Dependency,
  type EventGraph,
  type EventPriority,
  type Label,
  type Task
} from '@sagnex/contracts';
import { z } from 'zod';
import type { SagnexClient } from './client.js';
import { CliError } from './config.js';
import { computeDagreLayout, detectCycle, shortId } from './graph.js';

export const planTaskSpecSchema = z.object({
  key: z.string().trim().min(1, '任务 key 不能为空').max(64),
  title: createTaskInputSchema.shape.title,
  description: createTaskInputSchema.shape.description
});

export const planSpecSchema = z.object({
  title: createEventInputSchema.shape.title,
  description: createEventInputSchema.shape.description,
  priority: eventPrioritySchema.default('medium'),
  labels: z.array(z.string().trim().min(1)).default([]),
  tasks: z.array(planTaskSpecSchema).default([]),
  edges: z.array(z.tuple([z.string().trim().min(1), z.string().trim().min(1)])).default([])
});

export type PlanSpec = z.infer<typeof planSpecSchema>;

export interface PreparedPlanTask {
  key: string;
  title: string;
  description: string;
  positionX: number;
  positionY: number;
}

export interface PreparedPlan {
  title: string;
  description: string;
  priority: EventPriority;
  labels: Label[];
  labelIds: string[];
  tasks: PreparedPlanTask[];
  edges: Array<[string, string]>;
}

export interface PlanExecutionResult {
  dryRun: boolean;
  plan: PreparedPlan;
  event?: EventGraph;
  tasks?: Array<{ key: string; task: Task }>;
  dependencies?: Array<{ from: string; to: string; dependency: Dependency }>;
}

export function validateAndPreparePlan(rawInput: unknown, existingLabels: readonly Label[]): PreparedPlan {
  const parsed = planSpecSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CliError('Plan 规格校验失败', 1, 'PLAN_INVALID', parsed.error.issues);
  }
  const spec = parsed.data;

  // Validate task keys uniqueness
  const keySet = new Set<string>();
  for (const task of spec.tasks) {
    if (keySet.has(task.key)) {
      throw new CliError(`Plan 中存在重复的任务 key: "${task.key}"`, 1, 'PLAN_DUPLICATE_KEY');
    }
    keySet.add(task.key);
  }

  // Validate edges
  const seenEdges = new Set<string>();
  for (const [source, target] of spec.edges) {
    if (!keySet.has(source)) {
      throw new CliError(`依赖边引用了不存在的前置任务 key: "${source}"`, 1, 'PLAN_UNKNOWN_EDGE_KEY');
    }
    if (!keySet.has(target)) {
      throw new CliError(`依赖边引用了不存在的后继任务 key: "${target}"`, 1, 'PLAN_UNKNOWN_EDGE_KEY');
    }
    if (source === target) {
      throw new CliError(`依赖边不能自环: "${source}" -> "${target}"`, 1, 'PLAN_CYCLE');
    }
    const edgeId = `${source}->${target}`;
    if (seenEdges.has(edgeId)) {
      throw new CliError(`Plan 中存在重复依赖边: "${source}" -> "${target}"`, 1, 'PLAN_DUPLICATE_EDGE');
    }
    seenEdges.add(edgeId);
  }

  // Cycle detection
  const cycleKeys = detectCycle(
    spec.tasks.map((t) => t.key),
    spec.edges
  );
  if (cycleKeys) {
    throw new CliError(
      `Plan 任务依赖图存在环，涉及节点: ${cycleKeys.join(', ')}`,
      1,
      'PLAN_CYCLE',
      { cycleKeys }
    );
  }

  // Resolve labels by UUID or case-insensitive name
  const resolvedLabels: Label[] = [];
  const labelIdSet = new Set<string>();
  for (const labelRef of spec.labels) {
    const lower = labelRef.toLocaleLowerCase();
    const match = existingLabels.find(
      (label) => label.id.toLocaleLowerCase() === lower || label.name.trim().toLocaleLowerCase() === lower
    );
    if (!match) {
      throw new CliError(
        `未找到标签 "${labelRef}"，请先通过 "sagnex label create" 创建或检查名称`,
        1,
        'PLAN_UNKNOWN_LABEL',
        { label: labelRef, available: existingLabels.map((l) => l.name) }
      );
    }
    if (!labelIdSet.has(match.id)) {
      labelIdSet.add(match.id);
      resolvedLabels.push(match);
    }
  }

  // Pre-compute Dagre layout matching Web UI
  const positions = computeDagreLayout(
    spec.tasks.map((t) => t.key),
    spec.edges
  );

  const preparedTasks: PreparedPlanTask[] = spec.tasks.map((task) => {
    const pos = positions.get(task.key) ?? { x: 80, y: 80 };
    return {
      key: task.key,
      title: task.title,
      description: task.description,
      positionX: pos.x,
      positionY: pos.y
    };
  });

  // Final contract schema check on every task payload
  for (const task of preparedTasks) {
    createTaskInputSchema.parse({
      title: task.title,
      description: task.description,
      positionX: task.positionX,
      positionY: task.positionY
    });
  }
  createEventInputSchema.parse({
    title: spec.title,
    description: spec.description,
    priority: spec.priority,
    labelIds: resolvedLabels.map((l) => l.id)
  });

  return {
    title: spec.title,
    description: spec.description,
    priority: spec.priority,
    labels: resolvedLabels,
    labelIds: resolvedLabels.map((l) => l.id),
    tasks: preparedTasks,
    edges: spec.edges
  };
}

export async function executePlan(
  client: SagnexClient,
  rawInput: unknown,
  options: { dryRun?: boolean } = {}
): Promise<PlanExecutionResult> {
  const existingLabels = await client.listLabels();
  const prepared = validateAndPreparePlan(rawInput, existingLabels);

  if (options.dryRun) {
    return { dryRun: true, plan: prepared };
  }

  const createdEvent = await client.createEvent({
    title: prepared.title,
    description: prepared.description,
    priority: prepared.priority,
    labelIds: prepared.labelIds
  });

  const createdTasks: Array<{ key: string; task: Task }> = [];
  const taskIdByKey = new Map<string, string>();
  const createdDependencies: Array<{ from: string; to: string; dependency: Dependency }> = [];

  try {
    for (const item of prepared.tasks) {
      const task = await client.createTask(createdEvent.id, {
        title: item.title,
        description: item.description,
        positionX: item.positionX,
        positionY: item.positionY
      });
      createdTasks.push({ key: item.key, task });
      taskIdByKey.set(item.key, task.id);
    }

    for (const [from, to] of prepared.edges) {
      const sourceTaskId = taskIdByKey.get(from)!;
      const targetTaskId = taskIdByKey.get(to)!;
      const dependency = await client.createDependency(createdEvent.id, {
        sourceTaskId,
        targetTaskId
      });
      createdDependencies.push({ from, to, dependency });
    }
  } catch (error) {
    let compensated = false;
    let compensationError: string | undefined;
    try {
      const draftTitle = `[DRAFT-INCOMPLETE] ${prepared.title}`.slice(0, 160);
      await client.updateEvent(createdEvent.id, { title: draftTitle });
      await client.archiveEvent(createdEvent.id);
      compensated = true;
    } catch (compErr) {
      compensationError = compErr instanceof Error ? compErr.message : String(compErr);
    }

    const causeMsg = error instanceof Error ? error.message : String(error);
    const summaryLines = [
      `Plan 创建中途失败: ${causeMsg}`,
      `已创建事件: ${createdEvent.id} [${shortId(createdEvent.id)}]`,
      `已完成步骤: 任务 ${createdTasks.length}/${prepared.tasks.length}，依赖 ${createdDependencies.length}/${prepared.edges.length}`,
      compensated
        ? '已自动将半成品事件重命名为 [DRAFT-INCOMPLETE] 并归档隔离。'
        : `自动归档隔离失败 (${compensationError ?? 'unknown'})，请手动检查事件 ${createdEvent.id}。`
    ];

    throw new CliError(summaryLines.join('\n'), 1, 'PLAN_EXECUTION_FAILED', {
      eventId: createdEvent.id,
      compensated,
      compensationError,
      completedTasks: createdTasks.map((t) => ({ key: t.key, id: t.task.id, title: t.task.title })),
      completedDependencies: createdDependencies.map((d) => ({ from: d.from, to: d.to, id: d.dependency.id })),
      cause: causeMsg
    });
  }

  const finalEvent = await client.getEvent(createdEvent.id);
  return {
    dryRun: false,
    plan: prepared,
    event: finalEvent,
    tasks: createdTasks,
    dependencies: createdDependencies
  };
}
