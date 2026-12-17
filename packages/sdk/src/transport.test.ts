import { createSign, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CliError } from './config.js';
import { ApiError, HttpTransport } from './nodeTransport.js';

// Minimal pure-Node DER encoder to generate a valid self-signed X.509 v3 cert
// with SAN IP:127.0.0.1 and BasicConstraints CA:TRUE for real HTTPS TLS tests.
function derLen(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

function derSeq(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInt(value: Buffer | number): Buffer {
  let buf = typeof value === 'number' ? Buffer.from([value]) : value;
  if (buf[0]! & 0x80) buf = Buffer.concat([Buffer.from([0x00]), buf]);
  return derTag(0x02, buf);
}

function derBitString(buf: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
}

function derOctetString(buf: Buffer): Buffer {
  return derTag(0x04, buf);
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number);
  const out = [parts[0]! * 40 + parts[1]!];
  for (let i = 2; i < parts.length; i += 1) {
    let val = parts[i]!;
    const stack = [val & 0x7f];
    val >>= 7;
    while (val > 0) {
      stack.unshift((val & 0x7f) | 0x80);
      val >>= 7;
    }
    out.push(...stack);
  }
  return derTag(0x06, Buffer.from(out));
}

function derUtcTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, '0');
  const str = `${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return derTag(0x17, Buffer.from(str, 'ascii'));
}

function generateSelfSignedLocalhostCert(): { keyPem: string; certPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;

  // sha256WithRSAEncryption: 1.2.840.113549.1.1.11
  const sigAlg = derSeq(derOid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00]));
  // CN=127.0.0.1
  const name = derSeq(derSet(derSeq(derOid('2.5.4.3'), derTag(0x0c, Buffer.from('127.0.0.1', 'utf8')))));
  const notBefore = new Date(Date.now() - 60_000);
  const notAfter = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const validity = derSeq(derUtcTime(notBefore), derUtcTime(notAfter));

  // Extensions: BasicConstraints (CA:TRUE) + SubjectAltName (IP:127.0.0.1)
  const basicConstraints = derSeq(
    derOid('2.5.29.19'),
    derTag(0x01, Buffer.from([0xff])),
    derOctetString(derSeq(derTag(0x01, Buffer.from([0xff]))))
  );
  const san = derSeq(
    derOid('2.5.29.17'),
    derOctetString(derSeq(derTag(0x87, Buffer.from([127, 0, 0, 1]))))
  );
  const extensions = derTag(0xa3, derSeq(basicConstraints, san));

  const tbs = derSeq(
    derTag(0xa0, derInt(2)), // v3
    derInt(Buffer.from([0x01, 0x02, 0x03, 0x04])),
    sigAlg,
    name,
    validity,
    name,
    spki,
    extensions
  );

  const signer = createSign('RSA-SHA256');
  signer.update(tbs);
  const signature = signer.sign(privateKey);

  const certDer = derSeq(tbs, sigAlg, derBitString(signature));
  const b64 = certDer.toString('base64').match(/.{1,64}/g)!.join('\n');
  const certPem = `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { keyPem, certPem };
}

const tempDirs: string[] = [];
const servers: https.Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('HttpTransport custom CA TLS and Bearer auth', () => {
  it('enforces TLS verification (rejects untrusted cert) and succeeds when custom CA cert is configured', async () => {
    const { keyPem, certPem } = generateSelfSignedLocalhostCert();
    const dir = mkdtempSync(join(tmpdir(), 'sagnex-ca-test-'));
    tempDirs.push(dir);
    const caPath = join(dir, 'root.crt');
    writeFileSync(caPath, certPem, 'utf8');

    const server = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
      if (req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ name: 'sagnex', ok: true, authHeader: req.headers.authorization ?? null }));
        return;
      }
      if (req.method === 'DELETE' && req.url?.startsWith('/api/events/')) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'DESTRUCTIVE_BLOCKED', message: '高危操作已拦截' } }));
        return;
      }
      if (req.headers.authorization !== 'Bearer secret-token') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: '请先登录' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    servers.push(server);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `https://127.0.0.1:${port}`;

    // 1. Without caCertPath, TLS verification MUST fail
    const untrusted = new HttpTransport(baseUrl, { token: 'secret-token' });
    await expect(untrusted.request('/api/health')).rejects.toMatchObject({
      code: 'NETWORK_ERROR'
    });

    // 2. With caCertPath, TLS verification succeeds and Bearer header is sent
    const trusted = new HttpTransport(baseUrl, { token: 'secret-token', caCertPath: caPath });
    const health = await trusted.request<{ ok: boolean; authHeader: string }>('/api/health');
    expect(health.ok).toBe(true);
    expect(health.authHeader).toBe('Bearer secret-token');

    // 3. Parses 401 authRequired
    const badToken = new HttpTransport(baseUrl, { token: 'wrong', caCertPath: caPath });
    await expect(badToken.request('/api/data/info')).rejects.toSatisfy((err: unknown) => {
      return err instanceof ApiError && err.statusCode === 401 && err.authRequired === true;
    });

    // 4. Parses 403 destructiveBlocked
    await expect(
      trusted.request('/api/events/00000000-0000-0000-0000-000000000000', { method: 'DELETE' })
    ).rejects.toSatisfy((err: unknown) => {
      return err instanceof ApiError && err.statusCode === 403 && err.destructiveBlocked === true;
    });
  });

  it('throws CA_CERT_NOT_FOUND when caCertPath does not exist', () => {
    expect(() => new HttpTransport('https://127.0.0.1:443', { caCertPath: '/nonexistent/ca.crt' })).toThrowError(
      CliError
    );
  });
});
