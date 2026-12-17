import { EventEmitter } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import http from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { createTransportForProfile, HttpTransport, SshTunnel } from './nodeTransport.js';
import type { ResolvedProfile } from './config.js';
vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), spawn: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); });
function child() {
  const process = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), exitCode: null as number | null, killed: false, kill: vi.fn(() => { process.killed = true; queueMicrotask(() => process.emit('exit', 0)); return true; }) });
  return process;
}
it('starts a hidden SSH forward with explicit safety options and closes it', async () => {
  const process = child(); vi.mocked(spawn).mockReturnValue(process as unknown as ChildProcess);
  vi.spyOn(net, 'createConnection').mockImplementation(() => {
    const socket = Object.assign(new EventEmitter(), { setTimeout: vi.fn(), destroy: vi.fn() }); queueMicrotask(() => socket.emit('connect')); return socket as unknown as net.Socket;
  });
  const tunnel = await SshTunnel.open('server-alias', 'http://127.0.0.1:4784');
  expect(spawn).toHaveBeenCalledWith('ssh', expect.arrayContaining(['-N', 'ExitOnForwardFailure=yes', 'BatchMode=yes', 'server-alias', `127.0.0.1:${tunnel.localPort}:127.0.0.1:4784`]), { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  expect(tunnel.localUrl).toBe(`http://127.0.0.1:${tunnel.localPort}`); await tunnel.close(); await tunnel.close(); expect(process.kill).toHaveBeenCalledOnce();
});
it('kills a timed-out tunnel and reports a structured error', async () => {
  const process = child(); vi.mocked(spawn).mockReturnValue(process as unknown as ChildProcess);
  await expect(SshTunnel.open('server-alias', undefined, { timeoutMs: 0 })).rejects.toMatchObject({ code: 'SSH_TUNNEL_TIMEOUT' }); expect(process.kill).toHaveBeenCalled();
});
it('cleans up a tunnel when CA initialization fails', async () => {
  const close = vi.fn().mockResolvedValue(undefined); vi.spyOn(SshTunnel, 'open').mockResolvedValue({ localUrl: 'https://127.0.0.1:1234', close } as unknown as SshTunnel);
  await expect(createTransportForProfile({ mode: 'ssh-tunnel', sshHost: 'host', caCertPath: 'nonexistent-ca' } as ResolvedProfile)).rejects.toMatchObject({ code: 'CA_CERT_NOT_FOUND' }); expect(close).toHaveBeenCalledOnce();
});
it('Node transport sends headers and query values and preserves structured conflicts', async () => {
  const seen: { headers: http.IncomingHttpHeaders; url?: string; body: string }[] = [];
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', chunk => { body += String(chunk); }); req.on('end', () => { seen.push({ headers: req.headers, url: req.url, body }); res.writeHead(409, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { code: 'REVISION_CONFLICT', message: 'stale', details: { actual: 4 } } })); });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const transport = new HttpTransport(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, { token: 'secret' });
    await expect(transport.request('/api/events/e', { method: 'PATCH', headers: { 'Idempotency-Key': 'write-1' }, query: { archived: false, limit: 2 }, body: { expectedRevision: 3 } })).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT', details: { actual: 4 } });
    expect(seen).toHaveLength(1); expect(seen[0]!.headers).toMatchObject({ authorization: 'Bearer secret', 'idempotency-key': 'write-1' }); expect(seen[0]!.url).toBe('/api/events/e?archived=false&limit=2'); expect(JSON.parse(seen[0]!.body)).toEqual({ expectedRevision: 3 });
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
