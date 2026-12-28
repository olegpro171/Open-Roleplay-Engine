import { seedStory } from './support/story-fixture.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { X509Certificate } from 'node:crypto';
import { Readable } from 'node:stream';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError } from '../src/core/errors.js';
import { message } from '../src/shared/localization.js';
import { chatBehaviorStatusSchema } from '../src/shared/chat-behavior.js';
import { importConnection } from '../src/server/connection-files.js';
import { preparedDownloadSchema } from '../src/shared/downloads.js';
import { createApp } from '../src/server/app.js';
import { allowedLanHost, allowedLanPeer, isPrivateIPv4, lanInterfaces, lanSubnet } from '../src/server/lan-policy.js';
import type { PublishLanHostname } from '../src/server/lan-publication.js';
import { lanStatusSchema, type LanInterface, type LanSettings } from '../src/shared/lan.js';
import { startMockProvider } from './support/mock-provider.js';

const syntheticInterface: LanInterface = { id: 'fixture:127.0.0.1', name: 'fixture', address: '127.0.0.1', netmask: '255.0.0.0', prefix: 8 };
let directory: string;
let instance: Awaited<ReturnType<typeof createApp>>;
let available: LanInterface[];
let cookie: string;
let mock: Awaited<ReturnType<typeof startMockProvider>>;
let port: number;
let hostname: () => Promise<string>;

async function unusedPort() {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port.');
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}
async function start({ fresh = false, publishHostname = null, beforeListen }: {
  fresh?: boolean;
  publishHostname?: PublishLanHostname | null;
  beforeListen?: (app: typeof instance.app) => void;
} = {}) {
  instance = await createApp({
    database: join(directory, 'chat.sqlite'),
    databaseMustExist: !fresh,
    lan: { interfaces: () => available, hostname: () => hostname(), publishHostname },
  });
  if (fresh) seedStory(instance.store);
  beforeListen?.(instance.app);
  await instance.app.listen({ host: '127.0.0.1', port: 0 });
}
function command(url: string, payload: unknown, method: 'PUT' | 'POST' = 'PUT') {
  return instance.app.inject({ method, url, headers: { host: 'localhost', origin: 'http://localhost', cookie, 'content-type': 'application/json' }, payload: JSON.stringify(payload) });
}
async function status() {
  const response = await instance.app.inject({ method: 'GET', url: '/api/application/lan', headers: { host: 'localhost', cookie } });
  expect(response.statusCode).toBe(200);
  return lanStatusSchema.parse(response.json());
}
async function save(settings: Partial<LanSettings> = {}) {
  const before = await status();
  return command('/api/application/lan', { revision: before.revision, ...before.settings, enabled: true, automatic: false, interfaceId: syntheticInterface.id, port, ...settings });
}
// fetch has no per-request CA option. Use the installation's real public CA on
// the HTTPS leg, including for the streamed event and binary download checks.
async function fetchFixture(url: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}, ca?: string) {
  if (new URL(url).protocol === 'http:') return fetch(url, options);
  const root = ca ?? await instance.lan.publicRoot();
  return new Promise<Response>((resolve, reject) => {
    const req = request(url, { method: options.method, headers: options.headers, ca: root, agent: false }, response => {
      const body = options.method === 'HEAD' ? null : Readable.toWeb(response) as ReadableStream<Uint8Array>;
      resolve(new Response(body, { status: response.statusCode }));
    });
    req.on('error', reject);
    req.end(options.body);
  });
}
async function phone(path = '/api/session', options: { host?: string; servername?: string; peer?: string; method?: string; body?: unknown; origin?: string; authenticated?: boolean; token?: string; forwarded?: string } = {}) {
  const ca = await instance.lan.publicRoot();
  return new Promise<{ status: number; body: string; headers: import('node:http').IncomingHttpHeaders }>((resolve, reject) => {
    const outgoing = request({ ca, servername: options.servername ?? '', hostname: syntheticInterface.address, port, path, method: options.method ?? 'GET', localAddress: options.peer ?? '127.0.0.1', agent: false,
      headers: { host: options.host ?? `${syntheticInterface.address}:${port}`, ...(options.token || options.authenticated ? { cookie: options.token ?? cookie } : {}), ...(options.origin ? { origin: options.origin } : {}), ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.forwarded ? { 'x-forwarded-for': options.forwarded } : {}) } }, response => {
      let body = '';
      response.setEncoding('utf8'); response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body, headers: response.headers }));
    });
    outgoing.on('error', reject);
    outgoing.setTimeout(1500, () => outgoing.destroy(new Error('Fixture connection timed out.')));
    outgoing.end(options.body ? JSON.stringify(options.body) : undefined);
  });
}
beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'ore-lan-'));
  available = [{ ...syntheticInterface }];
  mock = await startMockProvider();
  port = await unusedPort();
  cookie = '';
  hostname = async () => 'ore-fixture.local';
  await start({ fresh: true });
  const setup = await command('/api/setup', { password: 'synthetic-lan-password' }, 'POST');
  expect(setup.statusCode).toBe(200);
  cookie = setup.cookies.map(value => `${value.name}=${value.value}`).join('; ');
});
afterEach(async () => {
  await instance.app.close();
  await mock.close();
  rmSync(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
});

it('starts off, requires owner authentication, and applies saved LAN settings without restarting the local listener', async () => {
  expect((await status()).runtime.state).toBe('off');
  expect((await status()).settings.automatic).toBe(true);
  await expect(phone()).rejects.toThrow();
  expect((await instance.app.inject({ url: '/api/application/lan' })).statusCode).toBe(401);
  const localAddress = instance.app.server.address();
  const enabled = await save();
  expect(enabled.statusCode).toBe(200);
  expect(lanStatusSchema.parse(enabled.json()).runtime).toEqual({ state: 'listening', interfaceName: syntheticInterface.name, subnet: '127.0.0.0/8', url: `https://ore-fixture.local:${port}`, ipv4Url: `https://127.0.0.1:${port}`, hostname: { state: 'available', url: `https://ore-fixture.local:${port}` } });
  expect(instance.app.server.address()).toEqual(localAddress);
  expect((await phone('/api/chat')).status).toBe(401);
  expect((await phone('/api/session', { host: `ORE-FIXTURE.LOCAL:${port}` })).status).toBe(200);
  const login = await phone('/api/login', { method: 'POST', host: `ore-fixture.local:${port}`, origin: `https://ore-fixture.local:${port}`, body: { password: 'synthetic-lan-password' } });
  expect(login.status).toBe(200);
  expect(login.headers['set-cookie']?.join(';')).toContain('HttpOnly');
  expect(login.headers['set-cookie']?.join(';')).toContain('SameSite=Strict');
  expect(login.headers['set-cookie']?.join(';')).toContain('Secure');
  const phoneCookie = login.headers['set-cookie']?.[0]?.split(';')[0];
  expect(phoneCookie).toBeTruthy();
  const snapshot = await phone('/api/chat', { token: phoneCookie });
  expect(snapshot.status).toBe(200);
  expect(JSON.parse(snapshot.body).id).toBe('main');
  expect(snapshot.headers['set-cookie']?.join(';')).toContain('Secure');
  const logout = await phone('/api/logout', { method: 'POST', token: phoneCookie, origin: `https://127.0.0.1:${port}`, body: {} });
  expect(logout.status).toBe(200);
  expect(logout.headers['set-cookie']?.join(';')).toContain('Secure');
  const remoteStatus = await phone('/api/application/lan', { authenticated: true });
  expect(lanStatusSchema.parse(JSON.parse(remoteStatus.body))).toMatchObject({ canConfigure: false, firewallHelp: null });
  // Even a loopback peer on the managed phone listener is not the desktop.
  for (const [method, path] of [['GET', '/api/application/operator'], ['PUT', '/api/application/operator'], ['POST', '/api/application/operator/clear']]) {
    const access = await phone(path, { method, authenticated: true, origin: `https://127.0.0.1:${port}`, body: method === 'GET' ? undefined : {} });
    expect(access.status).toBe(403);
    expect(JSON.parse(access.body)).toMatchObject({ code: 'desktop_required' });
  }
  expect((await save({ enabled: false })).statusCode).toBe(200);
  await expect(phone()).rejects.toThrow();
  expect((await status()).runtime.state).toBe('off');
  expect(instance.app.server.address()).toEqual(localAddress);
});

it('creates offline, rotates live trust, and keeps deletion effective across restart and attempted enables', async () => {
  const path = '/api/application/lan/certificate';
  const manage = async (action: string) => command(path, { action, revision: (await status()).revision }, 'POST');
  await expect(instance.lan.publicRoot()).rejects.toThrow();
  expect((await manage('create')).statusCode).toBe(200);
  const first = await instance.lan.publicRoot();
  expect((await status()).runtime.state).toBe('off');
  expect((await save()).statusCode).toBe(200);
  expect((await phone(path, { authenticated: true, method: 'POST', origin: `https://127.0.0.1:${port}`, body: { action: 'delete', revision: (await status()).revision } })).status).toBe(403);
  const revisionBeforeReplace = (await status()).revision;
  expect((await manage('replace')).statusCode).toBe(200);
  const second = await instance.lan.publicRoot();
  expect(second).not.toBe(first);
  expect((await status()).fingerprint).toBe(new X509Certificate(second).fingerprint256);
  expect((await command(path, { action: 'replace', revision: revisionBeforeReplace }, 'POST')).statusCode).toBe(409);
  const tlsDirectory = join(directory, 'chat.sqlite.lan.json.tls');
  const retiredRecord = readFileSync(join(tlsDirectory, 'authority.json'));
  const url = `https://127.0.0.1:${port}/api/session`;
  await expect(fetchFixture(url, {}, first)).rejects.toThrow();
  expect((await fetchFixture(url, {}, second)).status).toBe(200);
  expect((await manage('delete')).statusCode).toBe(200);
  expect(() => statSync(tlsDirectory)).toThrow();
  await expect(fetchFixture(url, {}, second)).rejects.toThrow();
  await instance.app.close();
  // Simulate a stop after the disabled settings commit but before key cleanup.
  mkdirSync(tlsDirectory);
  writeFileSync(join(tlsDirectory, 'authority.json'), retiredRecord);
  await start();
  await instance.lan.refresh();
  expect(() => statSync(tlsDirectory)).toThrow();
  expect(await status()).toMatchObject({ certificateRequired: true, settings: { enabled: false }, runtime: { state: 'off' } });
  expect((await save({ automatic: true })).statusCode).toBe(409);
  await expect(instance.lan.publicRoot()).rejects.toThrow();
  expect((await manage('create')).statusCode).toBe(200);
  expect((await status()).runtime.state).toBe('off');
  expect(await instance.lan.publicRoot()).not.toBe(second);
  expect((await save()).statusCode).toBe(200);
});

it('requires TLS and a matching trusted certificate, including for the first phone page', async () => {
  expect((await save()).statusCode).toBe(200);
  const url = `https://127.0.0.1:${port}/api/session`;
  await expect(fetch(url)).rejects.toThrow();
  await expect(fetch(`http://127.0.0.1:${port}/api/session`)).rejects.toThrow();
  await expect(phone('/api/session', { servername: 'another-device.local' })).rejects.toMatchObject({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
  expect((await phone('/api/session', { servername: 'ore-fixture.local' })).status).toBe(200);
  expect((await phone('/api/login', { method: 'POST', origin: `http://127.0.0.1:${port}`, body: { password: 'synthetic-lan-password' } })).status).toBe(403);
  const path = '/api/application/lan/certificate';
  const root = await instance.app.inject({ url: path, headers: { host: 'localhost', cookie } });
  expect(root.statusCode).toBe(200);
  const trusted = new X509Certificate(root.rawPayload);
  expect(trusted.ca).toBe(true);
  expect((await fetchFixture(url, {}, trusted.toString())).status).toBe(200);
  expect((await phone(path, { authenticated: true })).status).toBe(403);
  const qrPath = '/api/application/lan/qr';
  expect((await phone(qrPath, { authenticated: true })).status).toBe(403);
  expect((await instance.app.inject({ url: qrPath, headers: { host: 'localhost', cookie } })).headers['content-type']).toContain('image/svg+xml');
  expect((await instance.app.inject({ url: path, headers: { host: 'localhost' } })).statusCode).toBe(401);
});

it('admits a published bookmark for same-origin phone login and withdraws it independently of IPv4 and the legacy computer name', async () => {
  await instance.app.close();
  let name = '';
  let update: (name: string | null) => void = () => { throw new Error('Expected publication to start'); };
  await start({ publishHostname: (_binding, _port, label, notify) => {
    name = `${label}.local`;
    update = notify;
    return { close: async () => {} };
  } });
  expect((await save()).statusCode).toBe(200);
  const host = `${name}:${port}`;
  expect((await phone('/api/session', { host })).status).toBe(403);
  update(name);
  expect((await phone('/api/chat', { host })).status).toBe(401);
  const login = { host, servername: name, method: 'POST', origin: `https://${host}`, body: { password: 'synthetic-lan-password' } };
  expect((await phone('/api/login', { ...login, origin: `https://ore-fixture.local:${port}` })).status).toBe(403);
  const signedIn = await phone('/api/login', login);
  expect(signedIn.status).toBe(200);
  const token = signedIn.headers['set-cookie']?.[0]?.split(';')[0];
  expect((await phone('/api/chat', { host, token })).status).toBe(200);
  expect((await phone('/api/application/lan', { host })).status).toBe(401);
  expect((await phone('/api/session', { host: `${name}.foreign.example:${port}` })).status).toBe(403);
  update(null);
  expect((await phone('/api/session', { host })).status).toBe(403);
  expect((await phone('/api/session', { host: `ore-fixture.local:${port}` })).status).toBe(200);
  expect((await phone()).status).toBe(200);
});

it('rejects foreign hosts, origins, peers, forwarded addresses, remote setup and remote configuration', async () => {
  expect((await save()).statusCode).toBe(200);
  for (const host of ['attacker.example', `192.168.1.5:${port}`, `127.0.0.1:${port + 1}`, `localhost:${port}`, `127.0.0.1.attacker.example:${port}`, '127.0.0.1', `ore-fixture.local.attacker.example:${port}`, `ore-fixture.local:${port + 1}`]) expect((await phone('/api/session', { host })).status).toBe(403);
  expect((await phone('/api/session', { host: 'attacker.example', forwarded: '127.0.0.1' })).status).toBe(403);
  expect((await phone('/api/login', { method: 'POST', origin: 'http://attacker.example', body: { password: 'synthetic-lan-password' } })).status).toBe(403);
  expect((await phone('/api/login', { method: 'POST', origin: `https://ore-fixture.local:${port}`, body: { password: 'synthetic-lan-password' } })).status).toBe(403);
  expect((await phone('/api/setup', { method: 'POST', origin: `https://127.0.0.1:${port}`, body: { password: 'synthetic-lan-password' } })).status).toBe(403);
  expect((await phone('/api/application/lan', { method: 'PUT', origin: `https://127.0.0.1:${port}`, authenticated: true, body: { revision: 1, enabled: false, automatic: false, interfaceId: null, port } })).status).toBe(403);
  const forged = await instance.app.inject({ url: '/api/session', headers: { host: '192.168.1.20:3000', 'x-forwarded-for': '127.0.0.1' } });
  expect(forged.statusCode).toBe(403);
});

it.each(['local', 'LAN'] as const)('protects matched API reads and writes on the %s listener', async listener => {
  await instance.app.close();
  await start({ beforeListen: app => {
    // Model a transport URL that differs from the matched API route. The router
    // still dispatches ordinary HTTP requests to the real settings handlers.
    app.decorateRequest('url', { getter: () => '/transport-fixture' });
  } });
  expect((await save()).statusCode).toBe(200);
  const address = instance.app.server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a bound local listener.');
  const origin = listener === 'local' ? `http://127.0.0.1:${address.port}` : `https://127.0.0.1:${port}`;
  const url = `${origin}/api/application/chat-behavior`;
  const readSettings = async () => {
    const response = await fetchFixture(url, { headers: { cookie } });
    expect(response.status).toBe(200);
    return chatBehaviorStatusSchema.parse(await response.json());
  };
  const current = await readSettings();
  const update = { revision: current.revision, settings: { enterKeyBehavior: 'button-only' } };
  const write = (headers: Record<string, string>) => fetchFixture(url, {
    method: 'PUT', headers: { 'content-type': 'application/json', origin, ...headers }, body: JSON.stringify(update),
  });

  const anonymousRead = await fetchFixture(url);
  expect.soft(anonymousRead.status).toBe(401);
  expect.soft(await anonymousRead.json()).toMatchObject({ code: 'login_required' });
  const anonymousWrite = await write({});
  expect.soft(anonymousWrite.status).toBe(401);
  expect.soft(await anonymousWrite.json()).toMatchObject({ code: 'login_required' });
  expect.soft((await write({ cookie, origin: 'http://foreign.example' })).status).toBe(403);
  const stale = await write({ cookie, 'x-ore-epoch': 'stale' });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ code: 'dataset_changed' });
  expect(await readSettings()).toEqual(current);

  expect((await write({ cookie })).status).toBe(200);
  expect(await readSettings()).toMatchObject({ revision: current.revision + 1, settings: update.settings });
});

it('restricts backups, key-bearing profiles, their downloads and wipes to the local listener', async () => {
  expect((await save()).statusCode).toBe(200);
  const address = instance.app.server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a bound local listener.');
  const local = `http://127.0.0.1:${address.port}`;
  const lan = `https://127.0.0.1:${port}`;
  const id = instance.store.saveLibrary(instance.store.libraryRevision(), 'connections', {
    name: 'Profile', endpoint: mock.url, model: 'mock', contextWindow: 32000, maxOutputTokens: 1000, customParameters: {},
  }, undefined, 'synthetic-key');
  const post = (origin: string, path: string, body: unknown, accept = 'application/json') => fetchFixture(origin + path, {
    method: 'POST', headers: { cookie, origin, accept, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const get = (origin: string, path: string, method = 'GET') => fetchFixture(origin + path, { method, headers: { cookie } });
  const profile = `/api/library/connections/${id}/export`;
  for (const [path, body] of [
    ['/api/data/backup', { password: '' }],
    [profile, { password: '', includeApiKey: true }],
  ] as const) {
    for (const accept of ['application/json', 'application/octet-stream']) {
      expect((await post(lan, path, body, accept)).status).toBe(403);
    }
    const prepared = await post(local, path, body);
    expect(prepared.status).toBe(200);
    const ticket = preparedDownloadSchema.parse(await prepared.json());
    for (const method of ['HEAD', 'GET']) expect((await get(lan, ticket.url, method)).status).toBe(404);
    expect((await get(local, ticket.url)).status).toBe(200);
  }
  const keyless = await post(lan, profile, { password: '' });
  expect(keyless.status).toBe(200);
  const ticket = preparedDownloadSchema.parse(await keyless.json());
  const file = await get(lan, ticket.url);
  expect(file.status).toBe(200);
  const imported = await importConnection(Buffer.from(await file.arrayBuffer()).toString('base64'), '');
  expect(imported.connection.name).toBe('Profile');
  expect(imported.apiKey).toBeUndefined();

  const preview = '/api/data/wipe-preview';
  expect((await get(lan, preview)).status).toBe(403);
  const localPreview = await get(local, preview);
  expect(localPreview.status).toBe(200);
  const wipe = { ...await localPreview.json(), requestId: crypto.randomUUID(), overwrite: true };
  expect((await post(lan, '/api/data/wipe', wipe)).status).toBe(403);
  expect(instance.store.connectionApiKey(id)).toBe('synthetic-key');
  expect((await post(local, '/api/data/wipe', wipe)).status).toBe(200);
  expect(instance.store.libraries().connections).toHaveLength(0);
});

it('retains the last committed listener and settings on bind/write failure and rejects stale concurrent saves', async () => {
  expect((await save()).statusCode).toBe(200);
  const before = await status();
  const occupied = createServer();
  await new Promise<void>(resolve => occupied.listen(0, '127.0.0.1', resolve));
  const address = occupied.address();
  if (!address || typeof address === 'string') throw new Error('Missing occupied port.');
  try {
    const failed = await save({ port: address.port });
    expect(failed.statusCode).toBe(503);
    expect(failed.json().message).toContain('occupied');
    expect(await status()).toEqual(before);
    expect((await phone()).status).toBe(200);
  } finally { await new Promise<void>(resolve => occupied.close(() => resolve())); }
  const savedText = readFileSync(join(directory, 'chat.sqlite.lan.json'), 'utf8');
  const stale = await command('/api/application/lan', { ...before.settings, revision: 0 });
  expect(stale.statusCode).toBe(409);
  expect(readFileSync(join(directory, 'chat.sqlite.lan.json'), 'utf8')).toBe(savedText);

  // A directory at the atomic-rename target reliably fails, including as root.
  const blockedFile = join(directory, 'blocked');
  const other = await createApp({ database: join(directory, 'other.sqlite'), lan: { interfaces: () => available, settingsFile: blockedFile, hostname: async () => 'ore-fixture.local', publishHostname: null } });
  await other.app.listen({ host: '127.0.0.1', port: 0 });
  const previousPort = await unusedPort();
  const newPort = await unusedPort();
  try {
    const owner = await other.app.inject({ method: 'POST', url: '/api/setup', headers: { host: 'localhost', origin: 'http://localhost' }, payload: { password: 'synthetic-lan-password' } });
    expect(owner.statusCode).toBe(200);
    await other.lan.save({ revision: 0, enabled: true, automatic: false, interfaceId: syntheticInterface.id, port: previousPort });
    const committed = other.lan.status(true);
    renameSync(blockedFile, `${blockedFile}.retained`);
    mkdirSync(blockedFile);
    await expect(other.lan.save({ revision: 1, enabled: true, automatic: false, interfaceId: syntheticInterface.id, port: newPort })).rejects.toThrow();
    expect(other.lan.status(true)).toEqual(committed);
    expect((await fetchFixture(`https://127.0.0.1:${previousPort}/api/session`, {}, await other.lan.publicRoot())).status).toBe(200);
    await expect(fetch(`http://127.0.0.1:${newPort}/api/session`)).rejects.toThrow();
  } finally { await other.app.close(); }
  const simultaneous = await Promise.all([save({ enabled: false }), save({ enabled: false })]);
  expect(simultaneous.map(response => response.statusCode).sort()).toEqual([200, 409]);
});

it('validates settings and rejects a changed network before committing a prepared listener', async () => {
  for (const changes of [{ port: 80 }, { port: 65536 }, { enabled: 'yes' }, { revision: -1 }, { extra: true }]) {
    const invalid = await command('/api/application/lan', { revision: 0, enabled: true, automatic: false, interfaceId: syntheticInterface.id, port, ...changes });
    expect(invalid.statusCode).toBe(400);
  }
  expect((await save({ interfaceId: null })).statusCode).toBe(409);
  let entered: () => void = () => {};
  const readingHostname = new Promise<void>(resolve => { entered = resolve; });
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  hostname = async () => { entered(); await gate; return 'ore-fixture.local'; };
  const pending = instance.lan.save({ revision: 0, enabled: true, automatic: false, interfaceId: syntheticInterface.id, port });
  await readingHostname;
  available = [];
  release();
  await expect(pending).rejects.toThrow('network changed');
  expect((await status()).revision).toBe(0);
  expect((await status()).settings.enabled).toBe(false);
  await expect(phone()).rejects.toThrow();
});

it('keeps the local owner signed in and serves no LAN traffic when its existing issuer is damaged', async () => {
  expect((await save()).statusCode).toBe(200);
  const previousRoot = await instance.lan.publicRoot();
  await instance.app.close();
  const authorityFile = join(directory, 'chat.sqlite.lan.json.tls', 'authority.json');
  writeFileSync(authorityFile, 'damaged certificate authority');
  await start();
  expect((await status()).runtime).toMatchObject({ state: 'unavailable', localized: { key: 'lan_settings.certificate_failed' } });
  await expect(fetchFixture(`https://127.0.0.1:${port}/api/session`, {}, previousRoot)).rejects.toThrow();
  await expect(fetch(`http://127.0.0.1:${port}/api/session`)).rejects.toThrow();
  expect(readFileSync(authorityFile, 'utf8')).toBe('damaged certificate authority');
});

it('serves a non-cacheable 503 until saved LAN settings finish loading on the bound local listener', async () => {
  expect((await save()).statusCode).toBe(200);
  await instance.app.close();
  const localPort = await unusedPort();
  let releaseHostname!: (name: string) => void;
  const pendingHostname = new Promise<string>(resolve => { releaseHostname = resolve; });
  let resolvingHostname!: () => void;
  const restoring = new Promise<void>(resolve => { resolvingHostname = resolve; });
  const started = createApp({
    database: join(directory, 'chat.sqlite'), databaseMustExist: true,
    listen: { host: '127.0.0.1', port: localPort, signal: new AbortController().signal, onBound: () => {} },
    lan: { interfaces: () => available, hostname: () => { resolvingHostname(); return pendingHostname; }, publishHostname: null },
  });
  const session = () => fetch(`http://127.0.0.1:${localPort}/api/session`);
  try {
    await Promise.race([restoring, started.then(() => { throw new Error('Expected to wait for LAN startup.'); })]);
    const early = await session();
    expect(early.status).toBe(503);
    expect(early.headers.get('cache-control')).toBe('no-store');
    expect(await early.text()).toBe('');
  } finally {
    releaseHostname('ore-fixture.local');
    instance = await started;
  }
  const ready = await session();
  expect(ready.status).toBe(200);
  expect(await ready.json()).toMatchObject({ desktop: true });
});

it('restores enabled settings on restart, fails closed on network change, and allows recovery from local settings', async () => {
  expect((await save()).statusCode).toBe(200);
  if (process.platform !== 'win32') expect(statSync(join(directory, 'chat.sqlite.lan.json')).mode & 0o777).toBe(0o600);
  await instance.app.close();
  await start();
  expect((await status()).runtime.state).toBe('listening');
  expect((await phone()).status).toBe(200);
  available = [{ ...syntheticInterface, netmask: '255.255.255.0', prefix: 24 }];
  expect((await status()).runtime.state).toBe('unavailable');
  await expect(phone()).rejects.toThrow();
  expect((await status()).settings.enabled).toBe(true);
  await instance.app.close();
  await start();
  expect((await status()).runtime.state).toBe('unavailable');
  expect((await save()).statusCode).toBe(200);
  expect((await phone()).status).toBe(200);
  await save({ enabled: false });
  await instance.app.close();
  await start();
  expect((await status()).runtime.state).toBe('off');
});

it('fails closed for invalid saved settings and supports explicit replacement without changing chats', async () => {
  await instance.app.close();
  writeFileSync(join(directory, 'chat.sqlite.lan.json'), 'not valid JSON');
  await start();
  expect((await status()).runtime).toMatchObject({ state: 'unavailable', localized: { key: 'lan_settings.saved_settings_unreadable' } });
  expect((await instance.app.inject({ url: '/api/chat', headers: { cookie } })).statusCode).toBe(200);
  expect((await save({ enabled: false })).statusCode).toBe(200);
  expect((await status()).runtime.state).toBe('off');
});

it('keeps local recovery available when the saved LAN port is occupied on restart and can switch ports', async () => {
  expect((await save()).statusCode).toBe(200);
  await instance.app.close();
  const occupied = createServer();
  await new Promise<void>(resolve => occupied.listen(port, '127.0.0.1', resolve));
  try {
    await start();
    const current = await status();
    expect(current.runtime.state).toBe('unavailable');
    if (current.runtime.state !== 'unavailable') throw new Error('Missing bind error.');
    expect(current.runtime.message).toContain('occupied');
    expect(current.settings.enabled).toBe(true);
    expect((await instance.app.inject({ url: '/api/chat', headers: { cookie } })).statusCode).toBe(200);
  } finally { await new Promise<void>(resolve => occupied.close(() => resolve())); }
  expect((await save()).statusCode).toBe(200);
  const previousPort = port;
  const newPort = await unusedPort();
  expect((await save({ port: newPort })).statusCode).toBe(200);
  port = newPort;
  expect((await phone()).status).toBe(200);
  await expect(fetchFixture(`https://127.0.0.1:${previousPort}/api/session`)).rejects.toThrow();
});

it('disconnects LAN observers on disable while preserving server-owned generation', async () => {
  expect((await save()).statusCode).toBe(200);
  const snapshot = instance.store.snapshot();
  instance.store.saveSettings(snapshot.revision, { name: 'Mock', endpoint: mock.url, model: 'mock', contextWindow: 32000, maxOutputTokens: 1000, customParameters: {} }, snapshot.settings, 'synthetic-key');
  mock.setMode('hold');
  const sent = await phone('/api/turns', { authenticated: true, method: 'POST', origin: `https://127.0.0.1:${port}`,
    body: { revision: instance.store.snapshot().revision, requestId: crypto.randomUUID(), text: 'Wait at the gate.' } });
  expect(sent.status).toBe(202);
  await expect.poll(() => mock.requests.length).toBe(1);
  expect(mock.requests[0].authorization).toBe('Bearer synthetic-key');
  const stream = await fetchFixture(`https://127.0.0.1:${port}/api/events`, { headers: { cookie } });
  const reader = stream.body?.getReader();
  if (!reader) throw new Error('Missing observer.');
  await reader.read();
  const ended = reader.read().then(value => value.done, () => true);
  expect((await save({ enabled: false })).statusCode).toBe(200);
  expect(await ended).toBe(true);
  expect(instance.store.snapshot().generations[0].status).toBe('running');
  mock.finishAll();
  await expect.poll(() => instance.store.snapshot().generations[0].status).toBe('succeeded');
});

it.each([
  ['192.168.1.11', '255.255.255.0', 24, '192.168.1.0/24'],
  ['192.168.3.199', '255.255.254.0', 23, '192.168.2.0/23'],
  ['172.20.91.7', '255.255.0.0', 16, '172.20.0.0/16'],
  ['10.91.8.3', '255.0.0.0', 8, '10.0.0.0/8'],
  ['192.168.1.254', '255.255.255.252', 30, '192.168.1.252/30'],
])('advertises the network range for %s rather than the host address', (address, netmask, prefix, expected) => {
  expect(lanSubnet({ ...syntheticInterface, address, netmask, prefix })).toBe(expected);
});

it('limits peers to private addresses in the selected subnet and offers only eligible interface addresses', () => {
  const selected = { ...syntheticInterface, address: '192.168.5.10', netmask: '255.255.255.0', prefix: 24 };
  for (const peer of ['192.168.5.20', '::ffff:192.168.5.20', '127.0.0.1', '::1']) expect(allowedLanPeer(peer, selected)).toBe(true);
  for (const peer of ['192.168.6.20', '10.0.0.2', '8.8.8.8', 'fe80::1', '::ffff:8.8.8.8', undefined]) expect(allowedLanPeer(peer, selected)).toBe(false);
  expect(allowedLanHost('192.168.5.10:3000', selected, 3000, 'ore-fixture.local')).toBe(true);
  expect(allowedLanHost('192.168.5.10:3000.evil', selected, 3000, 'ore-fixture.local')).toBe(false);
  const adapter = (address: string, netmask = '255.255.255.0') => ({ address, netmask, family: 'IPv4' as const, mac: '02:00:00:00:00:01', internal: false, cidr: null });
  expect(lanInterfaces({
    en0: [adapter('192.168.5.10')], ethernet: [adapter('10.1.2.3', '255.255.0.0')],
    'VMware Network Adapter VMnet8': [adapter('192.168.170.1')],
    'VirtualBox Host-Only Network #2': [adapter('192.168.56.1')],
    'VirtualBox Host-Only Ethernet Adapter': [adapter('192.168.57.1')],
    'AmneziaVPN': [adapter('10.8.0.1')], 'Wi-Fi': [adapter('192.168.1.20')],
    utun0: [adapter('10.9.8.7')], docker0: [adapter('172.17.0.1')],
    public: [adapter('8.8.8.8')], pointToPoint: [adapter('10.0.0.2', '255.255.255.255')],
    invalidMask: [adapter('192.168.1.3', '255.0.255.0')], loopback: [{ ...adapter('127.0.0.1'), internal: true }],
  }).map(item => ({ name: item.name, address: item.address, prefix: item.prefix }))).toEqual([
    { name: 'en0', address: '192.168.5.10', prefix: 24 }, { name: 'ethernet', address: '10.1.2.3', prefix: 16 },
    { name: 'Wi-Fi', address: '192.168.1.20', prefix: 24 },
  ]);
  expect(isPrivateIPv4('172.16.0.1')).toBe(true);
  expect(isPrivateIPv4('172.31.255.254')).toBe(true);
  expect(isPrivateIPv4('172.32.0.1')).toBe(false);
});

it.each(['discovery', 'invalid'])('serves authenticated numeric-origin reads and writes with %s hostname failure, including restart', async failure => {
  hostname = failure === 'discovery'
    ? async () => { throw new AppError(503, 'lan_hostname_unavailable', message('errors.the_computer_s_local_hostname_could_not_be')); }
    : async () => 'ore.local.attacker.example';
  expect((await save()).statusCode).toBe(200);
  const committed = await status();
  expect(committed.runtime).toMatchObject({ state: 'listening', url: `https://127.0.0.1:${port}`, ipv4Url: `https://127.0.0.1:${port}`, hostname: { state: 'unavailable' } });
  const saved = readFileSync(join(directory, 'chat.sqlite.lan.json'), 'utf8');
  for (const host of [`ore-fixture.local:${port}`, `ore.local.attacker.example:${port}`, `null:${port}`, `undefined:${port}`, `127.0.0.1:${port + 1}`]) {
    expect((await phone('/api/session', { host })).status).toBe(403);
  }
  const login = await phone('/api/login', { method: 'POST', origin: `https://127.0.0.1:${port}`, body: { password: 'synthetic-lan-password' } });
  expect(login.status).toBe(200);
  const token = login.headers['set-cookie']?.[0]?.split(';')[0];
  if (!token) throw new Error('Missing numeric-host session cookie.');
  expect((await phone('/api/chat', { token })).status).toBe(200);
  const created = await phone('/api/chats', { method: 'POST', origin: `https://127.0.0.1:${port}`, token,
    body: { title: 'Numeric-origin story', targetInputTokens: 10000, connectionId: null, promptId: 'default', characterId: null, personaId: null } });
  expect(created.status).toBe(200);
  const id = JSON.parse(created.body).id;
  await instance.app.close();
  await start();
  expect((await status()).runtime).toEqual(committed.runtime);
  expect(readFileSync(join(directory, 'chat.sqlite.lan.json'), 'utf8')).toBe(saved);
  const reopened = await phone(`/api/chats/${id}`, { token });
  expect(reopened.status).toBe(200);
  expect(JSON.parse(reopened.body).settings.title).toBe('Numeric-origin story');
  expect((await save({ enabled: false })).statusCode).toBe(200);
  await expect(phone()).rejects.toThrow();
});

it('admits only the selected IPv4 when hostname metadata is unavailable', () => {
  const selected = { ...syntheticInterface, address: '192.168.5.10' };
  expect(allowedLanHost('192.168.5.10:3000', selected, 3000, null)).toBe(true);
  for (const host of ['192.168.5.11:3000', '192.168.5.10:3001', 'ore.local:3000', 'null:3000', 'undefined:3000', undefined]) {
    expect(allowedLanHost(host, selected, 3000, null)).toBe(false);
  }
});

it('confines passwordless sessions to the desktop and revokes every phone login when the password changes', async () => {
  const local = await command('/api/session', {}, 'POST');
  cookie = 'session=' + local.cookies[0].value;
  expect((await save()).statusCode).toBe(200);
  const origin = 'https://127.0.0.1:' + port;
  const session = await phone('/api/session', { method: 'POST', origin, body: {}, token: cookie });
  expect(JSON.parse(session.body)).toEqual({ authenticated: false, desktop: false });
  expect((await phone('/api/chat', { token: cookie })).status).toBe(401);
  const login = (password: string) => phone('/api/login', { method: 'POST', origin, body: { password } });
  const old = 'synthetic-lan-password';
  const tokens = await Promise.all([login(old), login(old)]).then(results => results.map(result => result.headers['set-cookie']![0].split(';')[0]));
  const body = { password: 'new-lan-password', passwordRevision: (await status()).passwordRevision };
  expect((await phone('/api/application/password', { method: 'PUT', origin, body, token: tokens[0] })).status).toBe(403);
  for (const token of tokens) expect((await phone('/api/chat', { token })).status).toBe(200);
  expect((await command('/api/application/password', body)).statusCode).toBe(200);
  for (const token of tokens) expect((await phone('/api/chat', { token })).status).toBe(401);
  expect((await login(old)).status).toBe(401);
  expect((await login(body.password)).status).toBe(200);
  expect((await status()).runtime.state).toBe('listening');
});

it('does not inherit enabled phone access beside a fresh passwordless database', async () => {
  expect((await save()).statusCode).toBe(200);
  await instance.app.close();
  instance = await createApp({ database: join(directory, 'new.sqlite'), lan: { settingsFile: join(directory, 'chat.sqlite.lan.json'),
    interfaces: () => available, hostname, publishHostname: null } });
  await instance.app.listen({ host: '127.0.0.1', port: 0 });
  const local = await command('/api/session', {}, 'POST');
  cookie = 'session=' + local.cookies[0].value;
  const before = await status();
  expect(before).toMatchObject({ settings: { enabled: false }, runtime: { state: 'off' }, passwordSet: false });
  expect((await command('/api/application/password', { password: 'new-password', passwordRevision: before.passwordRevision })).statusCode).toBe(200);
  await expect(phone()).rejects.toThrow();
  expect((await status()).settings.enabled).toBe(false);
});
