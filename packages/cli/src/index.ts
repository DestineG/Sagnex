#!/usr/bin/env node
import { SagnexClient } from './client.js';
import {
  cmdArchive,
  cmdBackupExport,
  cmdBrief,
  cmdComment,
  cmdDepAdd,
  cmdDepRm,
  cmdDigest,
  cmdDoctor,
  cmdDone,
  cmdEventCopy,
  cmdEventEdit,
  cmdHistory,
  cmdLabelCreate,
  cmdLabelList,
  cmdLayout,
  cmdList,
  cmdPause,
  cmdPlan,
  cmdProfileList,
  cmdProfileShow,
  cmdRestore,
  cmdSearch,
  cmdShow,
  cmdStart,
  cmdTaskAdd,
  cmdTaskDelete,
  cmdTaskEdit,
  type CommandOutput
} from './commands.js';
import { CliError, resolveProfile, type CliGlobalOverrides } from './config.js';
import { ApiError, createTransportForProfile } from './transport.js';

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

const VALUE_FLAGS = new Set([
  'profile',
  'url',
  'token',
  'ca-cert',
  'ssh-host',
  'config',
  'status',
  'priority',
  'label',
  'labels',
  'search',
  'file',
  'event',
  'color',
  'icon',
  'since',
  'output',
  'message',
  'desc',
  'title',
  'mode',
  'x',
  'y',
  'm',
  'o',
  'f'
]);

export function parseArgv(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx > 2) {
        const name = token.slice(2, eqIdx);
        flags[name] = token.slice(eqIdx + 1);
      } else {
        const name = token.slice(2);
        if (VALUE_FLAGS.has(name)) {
          const next = argv[i + 1];
          if (next === undefined) {
            throw new CliError(`选项 --${name} 缺少参数值`, 2, 'INVALID_ARGS');
          }
          flags[name] = next;
          i += 1;
        } else {
          flags[name] = true;
        }
      }
      continue;
    }
    if (token.startsWith('-') && token.length === 2) {
      const short = token.slice(1);
      if (VALUE_FLAGS.has(short)) {
        const next = argv[i + 1];
        if (next === undefined) {
          throw new CliError(`选项 -${short} 缺少参数值`, 2, 'INVALID_ARGS');
        }
        flags[short] = next;
        i += 1;
      } else {
        flags[short] = true;
      }
      continue;
    }
    positionals.push(token);
  }

  return { positionals, flags };
}

function strFlag(flags: Record<string, string | boolean>, ...names: string[]): string | undefined {
  for (const name of names) {
    const val = flags[name];
    if (typeof val === 'string') return val;
  }
  return undefined;
}

function boolFlag(flags: Record<string, string | boolean>, ...names: string[]): boolean {
  for (const name of names) {
    if (flags[name] === true) return true;
  }
  return false;
}

async function readStdinIfPiped(): Promise<string | undefined> {
  if (process.stdin.isTTY) return undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text.trim().length > 0 ? text : undefined;
}

const HELP_TEXT = `Sagnex CLI (@sagnex/cli)

用法:
  sagnex <command> [args] [options]

全局选项:
  --profile <name>    指定 Profile (默认读取配置 defaultProfile 或 SAGNEX_PROFILE)
  --json              以 JSON 格式输出
  --url <url>         覆盖服务地址
  --token <token>     覆盖 Bearer API Token
  --ca-cert <path>    覆盖自定义 CA 根证书路径
  --ssh-host <host>   使用 ssh-tunnel 模式连接指定 SSH 主机
  --config <path>     指定配置文件路径
  -h, --help          显示帮助

命令:
  doctor                                   检查配置、连通性、鉴权与服务端硬护栏
  profile list | profile show              查看 Profile 配置
  brief                                    活跃事件、进行中/暂停任务与 Ready Queue 总览
  list [--all|--archived] [--status ...] [--priority high|medium|low] [--label ...] [--search ...]
  show <event>                             查看事件拓扑分层、依赖与最新评论
  plan [--file <path>] [--dry-run]         批量校验、Dagre 预排版并创建事件与依赖图
  event edit <event> [--title <text>] [--desc <text>] [--priority high|medium|low] [--labels <name1,name2>]
  event copy <event> <new-title> [--mode shallow|deep]
  task add <event> <title> [--desc <text>] [--x <num>] [--y <num>]
  task edit <task> [--title <text>] [--desc <text>] [--event <event>]
  task delete <task> [--event <event>]
  dep add <event> <source-task> <target-task>
  dep rm <event> <source-task> <target-task> | dep rm <dependency-uuid>
  layout <event> [--file <positions.json>] 按文件更新或 Dagre 自动重排事件坐标
  start <task> [-m <comment>] [--force] [--event <event>]
  pause <task> [-m <comment>] [--event <event>]
  done <task> [-m <comment>] [--from-not-started] [--force] [--event <event>]
  comment <task> <content> [--event <event>]
  history <task> [--event <event>]
  archive <event> | restore <event>
  label list | label create <name> [--color #xxxxxx] [--icon <icon>]
  backup export [-o <path>]
  digest [--since 7d]                      基于单次快照聚合近期状态变更与评论
  search <query> [--deep]                  搜索事件 (--deep 跨任务/评论全文搜索)`;

export async function runCli(argv: readonly string[]): Promise<number> {
  const { positionals, flags } = parseArgv(argv);
  const jsonMode = boolFlag(flags, 'json');

  if (positionals.length === 0 || boolFlag(flags, 'h', 'help')) {
    console.log(HELP_TEXT);
    return 0;
  }

  const overrides: CliGlobalOverrides = {
    profile: strFlag(flags, 'profile'),
    url: strFlag(flags, 'url'),
    token: strFlag(flags, 'token'),
    caCert: strFlag(flags, 'ca-cert'),
    sshHost: strFlag(flags, 'ssh-host'),
    configPath: strFlag(flags, 'config')
  };

  const cmd = positionals[0]!;
  const sub = positionals[1];

  // Offline profile commands
  if (cmd === 'profile') {
    const { resolved, file } = resolveProfile(overrides);
    const out =
      sub === 'show'
        ? cmdProfileShow(resolved)
        : sub === 'list' || !sub
          ? cmdProfileList(file, resolved)
          : (() => {
              throw new CliError(`未知子命令: profile ${sub}`, 2, 'UNKNOWN_COMMAND');
            })();
    printOutput(out, jsonMode);
    return out.exitCode ?? 0;
  }

  const { resolved } = resolveProfile(overrides);
  const transport = await createTransportForProfile(resolved);
  const client = new SagnexClient(transport);

  try {
    let out: CommandOutput;
    switch (cmd) {
      case 'doctor':
        out = await cmdDoctor(client, resolved);
        break;
      case 'brief':
        out = await cmdBrief(client);
        break;
      case 'list':
        out = await cmdList(client, {
          all: boolFlag(flags, 'all'),
          archived: boolFlag(flags, 'archived'),
          status: strFlag(flags, 'status'),
          priority: strFlag(flags, 'priority'),
          label: strFlag(flags, 'label'),
          search: strFlag(flags, 'search')
        });
        break;
      case 'show':
        if (!sub) throw new CliError('用法: sagnex show <event>', 2, 'INVALID_ARGS');
        out = await cmdShow(client, sub);
        break;
      case 'plan': {
        const file = strFlag(flags, 'file', 'f');
        const stdinText = file ? undefined : await readStdinIfPiped();
        out = await cmdPlan(client, {
          file,
          stdinText,
          dryRun: boolFlag(flags, 'dry-run')
        });
        break;
      }
      case 'event': {
        if (sub === 'edit') {
          const eventRef = positionals[2];
          if (!eventRef) {
            throw new CliError('用法: sagnex event edit <event> [--title <text>] [--desc <text>] [--priority high|medium|low] [--labels <name1,name2>]', 2, 'INVALID_ARGS');
          }
          const rawLabels = strFlag(flags, 'labels');
          const labels = rawLabels !== undefined
            ? rawLabels.split(',').map((s) => s.trim()).filter((s) => s.length > 0)
            : undefined;
          out = await cmdEventEdit(client, eventRef, {
            title: strFlag(flags, 'title'),
            description: strFlag(flags, 'desc'),
            priority: strFlag(flags, 'priority'),
            labels
          });
        } else if (sub === 'copy') {
          const eventRef = positionals[2];
          const newTitle = positionals.slice(3).join(' ').trim();
          if (!eventRef || !newTitle) {
            throw new CliError('用法: sagnex event copy <event> <new-title> [--mode shallow|deep]', 2, 'INVALID_ARGS');
          }
          out = await cmdEventCopy(client, eventRef, newTitle, { mode: strFlag(flags, 'mode') });
        } else {
          throw new CliError(`未知子命令: event ${sub ?? ''}`, 2, 'UNKNOWN_COMMAND');
        }
        break;
      }
      case 'task': {
        if (sub === 'add') {
          const eventRef = positionals[2];
          const title = positionals.slice(3).join(' ').trim();
          if (!eventRef || !title) {
            throw new CliError('用法: sagnex task add <event> <title> [--desc <text>] [--x <num>] [--y <num>]', 2, 'INVALID_ARGS');
          }
          const rawX = strFlag(flags, 'x');
          const rawY = strFlag(flags, 'y');
          const x = rawX !== undefined ? Number(rawX) : undefined;
          const y = rawY !== undefined ? Number(rawY) : undefined;
          if ((x !== undefined && !Number.isFinite(x)) || (y !== undefined && !Number.isFinite(y))) {
            throw new CliError('--x 和 --y 必须是有效数字', 2, 'INVALID_ARGS');
          }
          out = await cmdTaskAdd(client, eventRef, title, {
            description: strFlag(flags, 'desc'),
            x,
            y
          });
        } else if (sub === 'edit') {
          const taskRef = positionals[2];
          if (!taskRef) {
            throw new CliError('用法: sagnex task edit <task> [--title <text>] [--desc <text>] [--event <event>]', 2, 'INVALID_ARGS');
          }
          out = await cmdTaskEdit(client, taskRef, {
            title: strFlag(flags, 'title'),
            description: strFlag(flags, 'desc'),
            eventQuery: strFlag(flags, 'event')
          });
        } else if (sub === 'delete') {
          const taskRef = positionals[2];
          if (!taskRef) {
            throw new CliError('用法: sagnex task delete <task> [--event <event>]', 2, 'INVALID_ARGS');
          }
          out = await cmdTaskDelete(client, taskRef, { eventQuery: strFlag(flags, 'event') });
        } else {
          throw new CliError(`未知子命令: task ${sub ?? ''}`, 2, 'UNKNOWN_COMMAND');
        }
        break;
      }
      case 'dep': {
        if (sub === 'add') {
          const eventRef = positionals[2];
          const sourceRef = positionals[3];
          const targetRef = positionals[4];
          if (!eventRef || !sourceRef || !targetRef) {
            throw new CliError('用法: sagnex dep add <event> <source-task> <target-task>', 2, 'INVALID_ARGS');
          }
          out = await cmdDepAdd(client, eventRef, sourceRef, targetRef);
        } else if (sub === 'rm') {
          const first = positionals[2];
          if (!first) {
            throw new CliError('用法: sagnex dep rm <event> <source-task> <target-task> 或 sagnex dep rm <dependency-uuid>', 2, 'INVALID_ARGS');
          }
          out = await cmdDepRm(client, first, positionals[3], positionals[4]);
        } else {
          throw new CliError(`未知子命令: dep ${sub ?? ''}`, 2, 'UNKNOWN_COMMAND');
        }
        break;
      }
      case 'layout':
        if (!sub) throw new CliError('用法: sagnex layout <event> [--file <positions.json>]', 2, 'INVALID_ARGS');
        out = await cmdLayout(client, sub, { file: strFlag(flags, 'file', 'f') });
        break;
      case 'start':
        if (!sub) throw new CliError('用法: sagnex start <task> [-m <comment>] [--force]', 2, 'INVALID_ARGS');
        out = await cmdStart(client, sub, {
          comment: strFlag(flags, 'm', 'message'),
          force: boolFlag(flags, 'force'),
          eventQuery: strFlag(flags, 'event')
        });
        break;
      case 'pause':
        if (!sub) throw new CliError('用法: sagnex pause <task> [-m <comment>]', 2, 'INVALID_ARGS');
        out = await cmdPause(client, sub, {
          comment: strFlag(flags, 'm', 'message'),
          eventQuery: strFlag(flags, 'event')
        });
        break;
      case 'done':
        if (!sub) throw new CliError('用法: sagnex done <task> [-m <comment>] [--from-not-started] [--force]', 2, 'INVALID_ARGS');
        out = await cmdDone(client, sub, {
          comment: strFlag(flags, 'm', 'message'),
          fromNotStarted: boolFlag(flags, 'from-not-started'),
          force: boolFlag(flags, 'force'),
          eventQuery: strFlag(flags, 'event')
        });
        break;
      case 'comment': {
        const content = positionals.slice(2).join(' ').trim();
        if (!sub || !content) throw new CliError('用法: sagnex comment <task> <content>', 2, 'INVALID_ARGS');
        out = await cmdComment(client, sub, content, { eventQuery: strFlag(flags, 'event') });
        break;
      }
      case 'history':
        if (!sub) throw new CliError('用法: sagnex history <task>', 2, 'INVALID_ARGS');
        out = await cmdHistory(client, sub, { eventQuery: strFlag(flags, 'event') });
        break;
      case 'archive':
        if (!sub) throw new CliError('用法: sagnex archive <event>', 2, 'INVALID_ARGS');
        out = await cmdArchive(client, sub);
        break;
      case 'restore':
        if (!sub) throw new CliError('用法: sagnex restore <event>', 2, 'INVALID_ARGS');
        out = await cmdRestore(client, sub);
        break;
      case 'label':
        if (sub === 'list' || !sub) {
          out = await cmdLabelList(client);
        } else if (sub === 'create') {
          const name = positionals[2];
          if (!name) throw new CliError('用法: sagnex label create <name> [--color #xxxxxx] [--icon <icon>]', 2, 'INVALID_ARGS');
          out = await cmdLabelCreate(client, name, {
            color: strFlag(flags, 'color'),
            icon: strFlag(flags, 'icon')
          });
        } else {
          throw new CliError(`未知子命令: label ${sub}`, 2, 'UNKNOWN_COMMAND');
        }
        break;
      case 'backup':
        if (sub !== 'export') throw new CliError('用法: sagnex backup export [-o <path>]', 2, 'INVALID_ARGS');
        out = await cmdBackupExport(client, { outputPath: strFlag(flags, 'o', 'output') });
        break;
      case 'digest':
        out = await cmdDigest(client, { since: strFlag(flags, 'since') });
        break;
      case 'search': {
        const query = positionals.slice(1).join(' ').trim();
        if (!query) throw new CliError('用法: sagnex search <query> [--deep]', 2, 'INVALID_ARGS');
        out = await cmdSearch(client, query, { deep: boolFlag(flags, 'deep') });
        break;
      }
      default:
        throw new CliError(`未知命令: ${cmd}（运行 sagnex --help 查看可用命令）`, 2, 'UNKNOWN_COMMAND');
    }

    printOutput(out, jsonMode);
    return out.exitCode ?? 0;
  } finally {
    await client.close();
  }
}

function printOutput(out: CommandOutput, jsonMode: boolean): void {
  if (jsonMode) {
    console.log(JSON.stringify(out.data, null, 2));
  } else if (out.text.length > 0) {
    console.log(out.text);
  }
}

function handleFatalError(error: unknown, jsonMode: boolean): number {
  if (error instanceof CliError) {
    if (jsonMode) {
      console.error(JSON.stringify({ error: { code: error.code, message: error.message, details: error.details } }, null, 2));
    } else {
      console.error(`错误 [${error.code}]: ${error.message}`);
    }
    return error.exitCode;
  }
  if (error instanceof ApiError) {
    if (jsonMode) {
      console.error(JSON.stringify({
        error: {
          code: `API_${error.statusCode}`,
          statusCode: error.statusCode,
          message: error.message,
          authRequired: error.authRequired,
          destructiveBlocked: error.destructiveBlocked,
          readOnly: error.readOnly,
          details: error.details
        }
      }, null, 2));
    } else {
      console.error(`API 错误 (${error.statusCode}): ${error.message}`);
    }
    return 1;
  }
  const msg = error instanceof Error ? error.message : String(error);
  if (jsonMode) {
    console.error(JSON.stringify({ error: { code: 'UNEXPECTED_ERROR', message: msg } }, null, 2));
  } else {
    console.error(`未知错误: ${msg}`);
  }
  return 1;
}

const isDirectExecution = process.argv[1] && (
  process.argv[1].endsWith('index.js') ||
  process.argv[1].endsWith('index.ts') ||
  process.argv[1].endsWith('sagnex')
);

if (isDirectExecution) {
  const jsonMode = process.argv.includes('--json');
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.exitCode = handleFatalError(err, jsonMode);
    });
}
