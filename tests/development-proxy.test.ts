import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import config from '../vite.config';

it('accepts commands from the Vite page and still rejects a different origin through the proxy', async () => {
  const proxy = config.server?.proxy?.['/api'];
  if (!proxy) throw new Error('Missing development API proxy');
  const directory = mkdtempSync(join(tmpdir(), 'ore-dev-proxy-'));
  const root = join(directory, 'client');
  let application: Awaited<ReturnType<typeof createApp>> | undefined;
  let dev: ViteDevServer | undefined;
  try {
    mkdirSync(root);
    application = await createApp({ database: join(directory, 'test.sqlite') });
    // Use the configured proxy behavior with an isolated loopback destination.
    const target = await application.app.listen({ host: '127.0.0.1', port: 0 });
    dev = await createServer({
      configFile: false, root, optimizeDeps: { noDiscovery: true },
      server: {
        host: '127.0.0.1', port: 0, hmr: false, watch: null,
        proxy: { '/api': typeof proxy === 'string' ? target : { ...proxy, target } },
      },
    });
    await dev.listen();
    const address = dev.httpServer?.address();
    if (!address || typeof address === 'string') throw new Error('Missing development address');
    const page = `http://127.0.0.1:${address.port}`;
    const setup = (origin: string) => fetch(`${page}/api/setup`, {
      method: 'POST', headers: { origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'synthetic-owner-password' }),
    });
    for (const origin of ['https://other.example', target]) {
      const rejected = await setup(origin);
      expect(rejected.status).toBe(403);
      expect(await rejected.json()).toMatchObject({ code: 'invalid_origin' });
    }
    const accepted = await setup(page);
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get('set-cookie')).toContain('session=');
    expect(await accepted.json()).toEqual({ ok: true });
  } finally {
    try { await Promise.all([dev?.close(), application?.app.close()]); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  }
});
