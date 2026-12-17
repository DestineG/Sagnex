export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' | 'HEAD';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  timeoutMs?: number;
}
export interface RawHttpResponse { statusCode: number; headers: Record<string, string | string[] | undefined>; text: string; json: unknown }
export interface Transport {
  request<T = unknown>(path: string, options?: RequestOptions): Promise<T>;
  requestRaw(path: string, options?: RequestOptions): Promise<RawHttpResponse>;
  close(): Promise<void>;
}
export class SagnexApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly details?: unknown) { super(message); this.name = 'SagnexApiError'; }
  get statusCode() { return this.status; }
  get authRequired() { return this.status === 401; }
  get destructiveBlocked() { return this.code === 'DESTRUCTIVE_BLOCKED'; }
  get readOnly() { return this.code === 'READ_ONLY_TOKEN'; }
}
export function decodeResponse<T>(response: RawHttpResponse): T {
  if (response.statusCode >= 200 && response.statusCode < 300) return (response.statusCode === 204 ? undefined : response.json) as T;
  const body = response.json as { error?: { code?: string; message?: string; details?: unknown } } | undefined;
  throw new SagnexApiError(response.statusCode, body?.error?.code ?? 'HTTP_ERROR', body?.error?.message ?? `HTTP ${response.statusCode}`, body?.error?.details);
}
export class FetchTransport implements Transport {
  constructor(private readonly baseUrl = '', private readonly options: { token?: string; fetch?: typeof fetch; timeoutMs?: number } = {}) {}
  async request<T>(path: string, options?: RequestOptions): Promise<T> { return decodeResponse<T>(await this.requestRaw(path, options)); }
  async requestRaw(path: string, options: RequestOptions = {}): Promise<RawHttpResponse> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options.query ?? {})) if (value !== undefined) query.set(key, String(value));
    const headers = { Accept: 'application/json', ...(this.options.token ? { Authorization: `Bearer ${this.options.token}` } : {}), ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...options.headers };
    const response = await (this.options.fetch ?? globalThis.fetch)(`${this.baseUrl.replace(/\/$/, '')}${path}${query.size ? `?${query}` : ''}`, { method: options.method ?? 'GET', headers, body: options.body === undefined ? undefined : JSON.stringify(options.body), signal: AbortSignal.timeout(options.timeoutMs ?? this.options.timeoutMs ?? 30000) });
    const text = await response.text();
    let json: unknown;
    try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
    return { statusCode: response.status, headers: Object.fromEntries(response.headers), text, json };
  }
  async close(): Promise<void> {}
}
