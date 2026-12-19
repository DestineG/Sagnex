import { CliError } from '@sagnex/sdk/node';
export interface ParsedArgs { positionals: string[]; flags: Record<string, string | boolean> }
const values = new Set(['due', 'profile', 'url', 'token', 'ca-cert', 'ssh-host', 'config', 'priority', 'label', 'labels', 'search', 'file', 'color', 'icon', 'since', 'until', 'output', 'message', 'desc', 'title', 'kind', 'node-kind', 'summary', 'task', 'to', 'from', 'retire-reason', 'idempotency-key', 'expected-revision', 'mode', 'x', 'y', 'm', 'o', 'f']);
const booleans = new Set(['clear-due', 'all', 'cache', 'focused', 'archived', 'apply', 'restore', 'event', 'dry-run', 'force', 'json', 'help', 'h']);
export function parseArgv(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [], flags: ParsedArgs['flags'] = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '--') { positionals.push(...argv.slice(i + 1)); break; }
    if (!token.startsWith('-')) { positionals.push(token); continue; }
    const [name, ...parts] = token.replace(/^--?/, '').split('=');
    if (!name || (!values.has(name) && !booleans.has(name))) throw new CliError(`Unknown option: ${token}`, 2, 'INVALID_ARGS');
    if (values.has(name) && !(name === 'task' && positionals[0] === 'relation')) {
      const value = parts.length ? parts.join('=') : argv[++i];
      if (value === undefined || value.startsWith('--')) throw new CliError(`Missing value: --${name}`, 2, 'INVALID_ARGS');
      flags[name] = value;
    } else {
      if (parts.length && !['true', 'false'].includes(parts.join('='))) throw new CliError(`Invalid boolean: ${token}`, 2, 'INVALID_ARGS');
      flags[name] = parts.length ? parts[0] === 'true' : true;
    }
  }
  return { positionals, flags };
}
export function stringFlag(flags: ParsedArgs['flags'], name: string): string | undefined { const value = flags[name]; return typeof value === 'string' ? value : undefined; }
