import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CliError, expandHomePath, maskToken, resolveProfile } from './config.js';

const tempDirs: string[] = [];

function makeTempConfig(content: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'sagnex-cli-cfg-'));
  tempDirs.push(dir);
  const filePath = join(dir, 'config.json');
  writeFileSync(filePath, JSON.stringify(content, null, 2), 'utf8');
  return filePath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('config resolution', () => {
  it('resolves CLI > env > config file precedence and expands ~ paths', () => {
    const configPath = makeTempConfig({
      defaultProfile: 'prod',
      profiles: {
        prod: {
          mode: 'https',
          url: 'https://106.15.239.166',
          caCertPath: '~/.config/sagnex/certs/root.crt',
          token: 'file_token_123456'
        },
        'prod-ssh': {
          mode: 'ssh-tunnel',
          sshHost: '545server1',
          remoteUrl: 'http://127.0.0.1:80',
          token: 'ssh_token_123456'
        }
      }
    });

    const fakeHome = join(tmpdir(), 'fake-home');

    // 1. From config file
    const fromFile = resolveProfile({ configPath }, {}, fakeHome).resolved;
    expect(fromFile.name).toBe('prod');
    expect(fromFile.mode).toBe('https');
    expect(fromFile.url).toBe('https://106.15.239.166');
    expect(fromFile.token).toBe('file_token_123456');
    expect(fromFile.caCertPath).toBe(join(fakeHome, '.config', 'sagnex', 'certs', 'root.crt'));

    // 2. Env overrides config file
    const fromEnv = resolveProfile(
      { configPath },
      {
        SAGNEX_PROFILE: 'prod-ssh',
        SAGNEX_TOKEN: 'env_token_999999'
      },
      fakeHome
    ).resolved;
    expect(fromEnv.name).toBe('prod-ssh');
    expect(fromEnv.mode).toBe('ssh-tunnel');
    expect(fromEnv.sshHost).toBe('545server1');
    expect(fromEnv.token).toBe('env_token_999999');

    // 3. CLI overrides env and config file
    const fromCli = resolveProfile(
      {
        configPath,
        profile: 'prod',
        url: 'http://127.0.0.1:4784/',
        token: 'cli_token_abcdef',
        caCert: '~/custom.crt'
      },
      {
        SAGNEX_PROFILE: 'prod-ssh',
        SAGNEX_URL: 'https://env.example.com',
        SAGNEX_TOKEN: 'env_token_999999'
      },
      fakeHome
    ).resolved;
    expect(fromCli.name).toBe('prod');
    expect(fromCli.mode).toBe('http');
    expect(fromCli.url).toBe('http://127.0.0.1:4784');
    expect(fromCli.token).toBe('cli_token_abcdef');
    expect(fromCli.caCertPath).toBe(join(fakeHome, 'custom.crt'));
  });

  it('throws PROFILE_NOT_FOUND when requesting an unknown profile', () => {
    const configPath = makeTempConfig({
      defaultProfile: 'prod',
      profiles: { prod: { url: 'https://106.15.239.166' } }
    });
    expect(() => resolveProfile({ configPath, profile: 'nonexistent' }, {})).toThrowError(CliError);
  });

  it('masks tokens and expands home paths cleanly', () => {
    expect(maskToken(undefined)).toBeNull();
    expect(maskToken('short')).toBe('****');
    expect(maskToken('sagnex_1234567890')).toBe('sagn...7890');
    expect(expandHomePath('~/a/b', '/home/tester')).toBe(join('/home/tester', 'a', 'b'));
  });
});
