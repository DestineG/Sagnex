#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { SagnexClient, SagnexApiError } from '@sagnex/sdk';
import { CliError, resolveProfile, createTransportForProfile, maskToken } from '@sagnex/sdk/node';
import { parseArgv, stringFlag } from './args.js';
import { executeCommand } from './commands.js';
export { parseArgv } from './args.js';
const help = `Sagnex v10
  brief [--all] [--cache]
  list [--kind project|domain|practice|collection] [--focused] [--archived] [--priority] [--label] [--search]
  show <event>
  focus list | add <event> [--task <task>] | rm <event> [--task <task>] [--all]
  done|start|pause <task> [--force] [-m <comment>]
  task add <event> <title> [--due YYYY-MM-DD]
  task edit <task> [--due YYYY-MM-DD | --clear-due]
  task comments <task-uuid> | task archive <task> [--restore]
  task move <task1,task2,...> --to <event> [--from <event>] [--apply] [--retire-reason <reason>]
  comment <target> <content> [--kind note|decision|milestone] [--event]
  relation add <event> <follows|contributes_to> <target> [--task] | rm <id>
  plan --file <path> [--dry-run]
  event edit <event> [--title] [--desc] [--kind] [--priority] [--summary] [--labels]
  event copy <event> <title> [--mode shallow|deep]
  archive|restore <event> | history <task> | layout <event> [--force] [--file <path>]
  dep add <event> <source> <target> | rm <id> [--retire-reason <reason>]
  digest [--since 7d] | timeline [--since 30d] | search <query>
  label list | create <name> [--color] [--icon] | backup export [-o <path>]
  doctor | profile list | profile show
Global: --profile --url --token --ca-cert --ssh-host --config --json
Writes: --idempotency-key <key>; revision-aware mutations: --expected-revision <number>`;
export async function runCli(argv: readonly string[]): Promise<number> {
  const parsed = parseArgv(argv), f = parsed.flags;
  if (!parsed.positionals.length || f.help || f.h) { console.log(help); return 0; }
  const s = (name: string) => stringFlag(f, name);
  const { resolved, file } = resolveProfile({ profile: s('profile'), url: s('url'), token: s('token'), caCert: s('ca-cert'), sshHost: s('ssh-host'), configPath: s('config') });
  if (parsed.positionals[0] === 'profile') {
    const data = parsed.positionals[1] === 'list' ? { defaultProfile: file.defaultProfile, profiles: Object.fromEntries(Object.entries(file.profiles).map(([name, profile]) => [name, { ...profile, token: maskToken(profile.token) }])) } : { ...resolved, token: maskToken(resolved.token) };
    console.log(JSON.stringify(data, null, 2)); return 0;
  }
  const client = new SagnexClient(await createTransportForProfile(resolved));
  try { const out = await executeCommand(client, parsed); console.log(f.json ? JSON.stringify(out.data, null, 2) : out.text); return out.exitCode ?? 0; }
  finally { await client.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch((error: unknown) => {
    console.error(JSON.stringify({ error: { code: error instanceof SagnexApiError || error instanceof CliError ? error.code : 'CLI_ERROR', status: error instanceof SagnexApiError ? error.status : undefined, message: error instanceof Error ? error.message : String(error), details: error instanceof SagnexApiError || error instanceof CliError ? error.details : undefined } }));
    process.exitCode = error instanceof CliError ? error.exitCode : 1;
  });
}
