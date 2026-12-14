import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { CliError, type ResolvedProfile } from './config.js';

export class ApiError extends Error {
  public readonly authRequired: boolean;
  public readonly destructiveBlocked: boolean;
  public readonly readOnly: boolean;

  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly details?: unknown,
    public readonly body?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ApiError';
    this.authRequired = body?.authRequired === true;
    this.destructiveBlocked = body?.destructiveBlocked === true;
    this.readOnly = body?.readOnly === true;
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' | 'HEAD';
  body?: unknown;
  query?: Record<string, string | boolean | undefined>;
  timeoutMs?: number;
}

export interface RawHttpResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json: unknown;
}

export interface Transport {
  request<T = unknown>(path: string, options?: RequestOptions): Promise<T>;
  requestRaw(path: string, options?: RequestOptions): Promise<RawHttpResponse>;
  close(): Promise<void>;
}

export class HttpTransport implements Transport {
  private readonly ca: Buffer | undefined;

  constructor(
    private readonly baseUrl: string,
    private readonly options: {
      token?: string;
      caCertPath?: string;
      timeoutMs?: number;
    } = {}
  ) {
    if (options.caCertPath) {
      if (!existsSync(options.caCertPath)) {
        throw new CliError(
          `自定义 CA 证书文件不存在: ${options.caCertPath}`,
          2,
          'CA_CERT_NOT_FOUND'
        );
      }
      this.ca = readFileSync(options.caCertPath);
    }
  }

  async request<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
    const response = await this.requestRaw(path, options);
    if (response.statusCode >= 200 && response.statusCode < 300) {
      if (response.statusCode === 204 || response.text.length === 0) {
        return undefined as T;
      }
      return response.json as T;
    }
    const bodyObj =
      response.json && typeof response.json === 'object' && !Array.isArray(response.json)
        ? (response.json as Record<string, unknown>)
        : undefined;
    const message =
      typeof bodyObj?.message === 'string'
        ? bodyObj.message
        : `HTTP ${response.statusCode}`;
    throw new ApiError(response.statusCode, message, bodyObj?.details, bodyObj);
  }

  async requestRaw(path: string, options: RequestOptions = {}): Promise<RawHttpResponse> {
    const method = options.method ?? 'GET';
    const targetUrl = new URL(path.startsWith('/') ? path : `/${path}`, `${this.baseUrl}/`);
    if (options.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined) {
          targetUrl.searchParams.set(key, String(value));
        }
      }
    }

    const payload = options.body !== undefined ? JSON.stringify(options.body) : undefined;
    const headers: Record<string, string> = {
      Accept: 'application/json'
    };
    if (this.options.token) {
      headers.Authorization = `Bearer ${this.options.token}`;
    }
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }

    const isHttps = targetUrl.protocol === 'https:';
    const timeoutMs = options.timeoutMs ?? this.options.timeoutMs ?? 30_000;

    return new Promise<RawHttpResponse>((resolvePromise, rejectPromise) => {
      const reqOptions: https.RequestOptions = {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || (isHttps ? 443 : 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method,
        headers,
        timeout: timeoutMs,
        ...(isHttps
          ? {
              rejectUnauthorized: true,
              ...(this.ca ? { ca: this.ca } : {})
            }
          : {})
      };

      const req = (isHttps ? https.request : http.request)(reqOptions, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer | string) => {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: unknown = undefined;
          if (text.length > 0) {
            try {
              json = JSON.parse(text);
            } catch {
              json = undefined;
            }
          }
          resolvePromise({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            text,
            json
          });
        });
      });

      req.on('timeout', () => {
        req.destroy(new CliError(`请求超时 (${timeoutMs}ms): ${method} ${targetUrl.pathname}`, 1, 'NETWORK_TIMEOUT'));
      });

      req.on('error', (error) => {
        if (error instanceof CliError) {
          rejectPromise(error);
          return;
        }
        rejectPromise(
          new CliError(
            `网络请求失败 (${method} ${targetUrl.toString()}): ${error.message}`,
            1,
            'NETWORK_ERROR',
            { cause: error.message }
          )
        );
      });

      if (payload !== undefined) {
        req.write(payload);
      }
      req.end();
    });
  }

  async close(): Promise<void> {
    // No persistent resources
  }
}

async function allocateFreePort(): Promise<number> {
  return new Promise<number>((resolvePort, rejectPort) => {
    const server = net.createServer();
    server.unref();
    server.on('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => rejectPort(new Error('无法分配本地临时端口')));
        return;
      }
      const { port } = address;
      server.close((err) => {
        if (err) rejectPort(err);
        else resolvePort(port);
      });
    });
  });
}

async function canConnectTcp(port: number): Promise<boolean> {
  return new Promise<boolean>((resolveConnect) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(300);
    socket.once('connect', () => {
      socket.destroy();
      resolveConnect(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolveConnect(false);
    });
    socket.once('error', () => {
      socket.destroy();
      resolveConnect(false);
    });
  });
}

export class SshTunnel {
  private child: ChildProcess | null = null;

  constructor(
    public readonly localPort: number,
    public readonly localUrl: string,
    child: ChildProcess
  ) {
    this.child = child;
  }

  static async open(
    sshHost: string,
    remoteUrl = 'http://127.0.0.1:80',
    options: { timeoutMs?: number; sshBinary?: string } = {}
  ): Promise<SshTunnel> {
    const parsed = new URL(remoteUrl);
    const remoteHost = parsed.hostname || '127.0.0.1';
    const remotePort = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
    const localPort = await allocateFreePort();
    const sshBinary = options.sshBinary ?? 'ssh';
    const timeoutMs = options.timeoutMs ?? 10_000;

    const child = spawn(
      sshBinary,
      [
        '-N',
        '-o',
        'ExitOnForwardFailure=yes',
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=8',
        '-L',
        `127.0.0.1:${localPort}:${remoteHost}:${remotePort}`,
        sshHost
      ],
      {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true
      }
    );

    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });

    let exited = false;
    let exitCode: number | null = null;
    child.once('exit', (code) => {
      exited = true;
      exitCode = code;
    });

    const spawnError = new Promise<never>((_, reject) => {
      child.once('error', (err) => {
        reject(new CliError(`启动 ssh 隧道失败: ${err.message}`, 1, 'SSH_SPAWN_ERROR'));
      });
    });

    const waitReady = (async () => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (exited) {
          throw new CliError(
            `SSH 隧道提前退出 (code=${exitCode ?? 'null'}): ${stderr.trim() || '请检查 ssh 配置与连通性'}`,
            1,
            'SSH_TUNNEL_FAILED'
          );
        }
        if (await canConnectTcp(localPort)) {
          return new SshTunnel(localPort, `${parsed.protocol}//127.0.0.1:${localPort}`, child);
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      child.kill();
      throw new CliError(
        `SSH 隧道建立超时 (${timeoutMs}ms): ${stderr.trim() || sshHost}`,
        1,
        'SSH_TUNNEL_TIMEOUT'
      );
    })();

    return Promise.race([waitReady, spawnError]);
  }

  async close(): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null || child.killed) {
      this.child = null;
      return;
    }
    this.child = null;
    await new Promise<void>((resolveClose) => {
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolveClose();
      }, 1500);
      child.once('exit', () => {
        clearTimeout(timer);
        resolveClose();
      });
      try {
        child.kill();
      } catch {
        clearTimeout(timer);
        resolveClose();
      }
    });
  }
}

export async function createTransportForProfile(profile: ResolvedProfile): Promise<Transport> {
  if (profile.mode === 'ssh-tunnel') {
    if (!profile.sshHost) {
      throw new CliError('ssh-tunnel 模式缺少 sshHost', 2, 'CONFIG_MISSING_SSH_HOST');
    }
    const tunnel = await SshTunnel.open(profile.sshHost, profile.remoteUrl);
    const inner = new HttpTransport(tunnel.localUrl, {
      token: profile.token,
      caCertPath: profile.caCertPath
    });
    return {
      request: (path, options) => inner.request(path, options),
      requestRaw: (path, options) => inner.requestRaw(path, options),
      close: async () => {
        await inner.close();
        await tunnel.close();
      }
    };
  }
  return new HttpTransport(profile.url, {
    token: profile.token,
    caCertPath: profile.caCertPath
  });
}
