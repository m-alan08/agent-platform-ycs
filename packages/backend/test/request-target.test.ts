import { connect } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startServer } from './helpers';

describe('malformed request targets', () => {
  let s: Awaited<ReturnType<typeof startServer>>;
  beforeEach(async () => {
    s = await startServer();
  });
  afterEach(async () => {
    await s.close();
    s.cleanup();
  });

  /** fetch() normalizes the request target, so malformed ones have to go over a raw socket. */
  const raw = (target: string) =>
    new Promise<string>((resolve, reject) => {
      const { port, hostname } = new URL(s.url);
      const sock = connect(Number(port), hostname, () =>
        sock.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`),
      );
      let out = '';
      sock.setTimeout(3000, () => sock.destroy(new Error('no response')));
      sock.on('data', (d) => (out += d.toString()));
      sock.on('end', () => resolve(out));
      sock.on('error', reject);
    });

  it.each(['//', 'http://', '/v1/tasks/%E0%A4%A'])(
    'answers the malformed target %s with 400 and keeps serving',
    async (target) => {
      expect(await raw(target)).toMatch(/^HTTP\/1\.1 400 /);
      expect((await s.call('GET', '/health')).status).toBe(200);
    },
  );
});
