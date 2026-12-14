import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';

export const profileModeSchema = z.enum(['https', 'http', 'ssh-tunnel']);
export type ProfileMode = z.infer<typeof profileModeSchema>;

export const profileEntrySchema = z.object({
  mode: profileModeSchema.optional(),
  url: z.string().trim().min(1).optional(),
  remoteUrl: z.string().trim().min(1).optional(),
  sshHost: z.string().trim().min(1).optional(),
  caCertPath: z.string().trim().min(1).optional(),
  token: z.string().trim().min(1).optional()
});

export const cliConfigFileSchema = z.object({
  defaultProfile: z.string().trim().min(1).default('prod'),
  profiles: z.record(z.string(), profileEntrySchema).default({})
});

export type ProfileEntry = z.infer<typeof profileEntrySchema>;
export type CliConfigFile = z.infer<typeof cliConfigFileSchema>;

export interface CliGlobalOverrides {
  profile?: string;
  url?: string;
  token?: string;
  caCert?: string;
  sshHost?: string;
  configPath?: string;
}

export interface ResolvedProfile {
  name: string;
  mode: ProfileMode;
  url: string;
  remoteUrl: string;
  sshHost?: string;
  caCertPath?: string;
  token?: string;
  configPath: string;
  configExists: boolean;
}

export class CliError extends Error {
  constructor(
    message: string,
    public readonly exitCode = 1,
    public readonly code = 'CLI_ERROR',
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'CliError';
  }
}

export function expandHomePath(inputPath: string, homeDir = homedir()): string {
  if (inputPath === '~') return homeDir;
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return join(homeDir, inputPath.slice(2));
  }
  return inputPath;
}

export function resolveConfigPath(
  overrides: Pick<CliGlobalOverrides, 'configPath'> = {},
  env: NodeJS.ProcessEnv = process.env,
  homeDir = homedir()
): string {
  const raw = overrides.configPath?.trim() || env.SAGNEX_CONFIG?.trim();
  if (raw) {
    const expanded = expandHomePath(raw, homeDir);
    return isAbsolute(expanded) ? expanded : resolve(expanded);
  }
  return join(homeDir, '.config', 'sagnex', 'config.json');
}

export function loadConfigFile(
  configPath: string
): { config: CliConfigFile; exists: boolean } {
  if (!existsSync(configPath)) {
    return {
      config: { defaultProfile: 'prod', profiles: {} },
      exists: false
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    throw new CliError(
      `配置文件 JSON 解析失败 (${configPath}): ${error instanceof Error ? error.message : String(error)}`,
      2,
      'CONFIG_PARSE_ERROR'
    );
  }
  const result = cliConfigFileSchema.safeParse(parsed);
  if (!result.success) {
    throw new CliError(
      `配置文件格式无效 (${configPath})`,
      2,
      'CONFIG_INVALID',
      result.error.issues
    );
  }
  return { config: result.data, exists: true };
}

export function maskToken(token: string | undefined): string | null {
  if (!token) return null;
  if (token.length <= 8) return '****';
  return `${token.slice(0, 4)}...${token.slice(-4)}`;
}

export function resolveProfile(
  overrides: CliGlobalOverrides = {},
  env: NodeJS.ProcessEnv = process.env,
  homeDir = homedir()
): { resolved: ResolvedProfile; file: CliConfigFile } {
  const configPath = resolveConfigPath(overrides, env, homeDir);
  const { config, exists } = loadConfigFile(configPath);

  const profileName =
    overrides.profile?.trim() ||
    env.SAGNEX_PROFILE?.trim() ||
    config.defaultProfile ||
    'prod';

  const hasExplicitProfile = Boolean(overrides.profile?.trim() || env.SAGNEX_PROFILE?.trim());
  const entry = config.profiles[profileName];
  if (hasExplicitProfile && exists && !entry && !overrides.url && !env.SAGNEX_URL && !overrides.sshHost && !env.SAGNEX_SSH_HOST) {
    const available = Object.keys(config.profiles);
    throw new CliError(
      `未找到 Profile "${profileName}"${available.length > 0 ? `（可用: ${available.join(', ')}）` : ''}`,
      2,
      'PROFILE_NOT_FOUND',
      { profile: profileName, available }
    );
  }

  const cliUrl = overrides.url?.trim();
  const envUrl = env.SAGNEX_URL?.trim();
  const url = cliUrl || envUrl || entry?.url || (profileName === 'local' ? 'http://127.0.0.1:4784' : '');

  const cliSshHost = overrides.sshHost?.trim();
  const envSshHost = env.SAGNEX_SSH_HOST?.trim();
  const sshHost = cliSshHost || envSshHost || entry?.sshHost || undefined;

  const cliToken = overrides.token?.trim();
  const envToken = env.SAGNEX_TOKEN?.trim();
  const token = cliToken || envToken || entry?.token || undefined;

  const cliCaCert = overrides.caCert?.trim();
  const envCaCert = env.SAGNEX_CA_CERT?.trim();
  const rawCaCert = cliCaCert || envCaCert || entry?.caCertPath || undefined;
  const caCertPath = rawCaCert ? expandHomePath(rawCaCert, homeDir) : undefined;

  let mode: ProfileMode;
  if (cliSshHost) {
    mode = 'ssh-tunnel';
  } else if (cliUrl) {
    mode = cliUrl.startsWith('https://') ? 'https' : 'http';
  } else if (envSshHost && !envUrl) {
    mode = 'ssh-tunnel';
  } else if (envUrl) {
    mode = envUrl.startsWith('https://') ? 'https' : 'http';
  } else if (entry?.mode) {
    mode = entry.mode;
  } else if (sshHost) {
    mode = 'ssh-tunnel';
  } else if (url.startsWith('https://')) {
    mode = 'https';
  } else {
    mode = 'http';
  }

  const remoteUrl = entry?.remoteUrl || 'http://127.0.0.1:80';

  if (mode === 'ssh-tunnel' && !sshHost) {
    throw new CliError(
      `Profile "${profileName}" 使用 ssh-tunnel 模式，但未配置 sshHost`,
      2,
      'CONFIG_MISSING_SSH_HOST'
    );
  }
  if (mode !== 'ssh-tunnel' && !url) {
    throw new CliError(
      `未配置服务地址 (url)。请通过 ~/.config/sagnex/config.json、SAGNEX_URL 或 --url 指定。`,
      2,
      'CONFIG_MISSING_URL'
    );
  }

  return {
    resolved: {
      name: profileName,
      mode,
      url: url.replace(/\/+$/, ''),
      remoteUrl: remoteUrl.replace(/\/+$/, ''),
      sshHost,
      caCertPath,
      token,
      configPath,
      configExists: exists
    },
    file: config
  };
}
