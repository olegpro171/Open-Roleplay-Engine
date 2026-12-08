import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { createApp } from '../src/server/app.js';

it('serves the built scripts and styles as gzip or plain bytes at the same URL', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ore-static-assets-'));
  const staticDirectory = join(directory, 'client');
  try {
    execFileSync(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'build', '--outDir', staticDirectory, '--emptyOutDir'], {
      env: { ...process.env, NODE_ENV: 'production' },
    });
    const index = join(staticDirectory, 'index.html');
    // Exercise Windows checkout line endings even when the test runs on macOS or Linux.
    writeFileSync(index, readFileSync(index, 'utf8').replace(/\r?\n/g, '\r\n'));
    const assets = join(staticDirectory, 'assets');
    const files = readdirSync(assets).filter(name => /\.(js|css)$/.test(name));
    expect(new Set(files.map(name => extname(name)))).toEqual(new Set(['.js', '.css']));
    const { app } = await createApp({ staticDirectory, database: join(directory, 'test.sqlite') });
    try {
      const document = await app.inject({ url: '/' });
      expect(document.statusCode).toBe(200);
      const script = /<script id="story-startup-layout">([\s\S]*?)<\/script>/.exec(document.body)?.[1];
      if (!script) throw new Error('Missing built Story layout script');
      expect(script).toContain('\r\n');
      // The HTML parser normalizes newlines before CSP hashes inline script text.
      const hash = createHash('sha256').update(script.replace(/\r\n?/g, '\n')).digest('base64');
      expect(document.headers['content-security-policy']).toContain(`script-src 'self' 'sha256-${hash}';`);

      for (const name of files) {
        const original = readFileSync(join(assets, name));
        const url = `/assets/${name}`;
        const gzip = await app.inject({ url, headers: { 'accept-encoding': 'br, gzip' } });
        expect(gzip.statusCode).toBe(200);
        expect(gzip.headers['content-encoding']).toBe('gzip');
        expect(gzip.headers.vary).toMatch(/accept-encoding/i);
        expect(gzip.headers['content-type']).toContain(name.endsWith('.css') ? 'text/css' : 'javascript');
        expect(gunzipSync(gzip.rawPayload).equals(original)).toBe(true);

        const plain = await app.inject({ url, headers: { 'accept-encoding': 'identity' } });
        expect(plain.statusCode).toBe(200);
        expect(plain.headers['content-encoding']).toBeUndefined();
        expect(plain.headers.vary).toMatch(/accept-encoding/i);
        expect(plain.rawPayload.equals(original)).toBe(true);
      }
    } finally { await app.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
