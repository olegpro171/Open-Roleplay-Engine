import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/server/app.js';
import { sessionHash } from '../src/server/auth.js';

const day = 86_400_000;
const start = Date.UTC(2026, 0, 1);
const password = 'synthetic-owner-password';
let now: number;
let directory: string;
let instance: Awaited<ReturnType<typeof createApp>> | undefined;

async function open(secure = false) {
  instance = await createApp({ database: join(directory, 'chat.sqlite'), https: secure ? {} : undefined });
  return instance;
}

function post(path: string, payload: object, cookie = '', origin = 'http://localhost') {
  return instance!.app.inject({ method: 'POST', url: path, headers: { host: 'localhost', origin, cookie }, payload });
}

function get(path: string, cookie = '') {
  return instance!.app.inject({ url: path, headers: { host: 'localhost', cookie } });
}

async function signIn(path: '/api/setup' | '/api/login' = '/api/setup') {
  const response = await post(path, { password });
  expect(response.statusCode).toBe(200);
  return response.cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
}

function expectRenewal(response: Awaited<ReturnType<typeof get>>, session: string) {
  expect(response.statusCode).toBe(200);
  expect(response.cookies).toEqual([expect.objectContaining({
    name: 'session', value: session.slice('session='.length), maxAge: 2_592_000,
    httpOnly: true, sameSite: 'Strict', path: '/',
  })]);
}

function holdRead(app: Awaited<ReturnType<typeof open>>['app']) {
  let markEntered!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { markEntered = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  app.get('/api/delayed-read', async () => {
    markEntered();
    await released;
    return { ok: true };
  });
  return { entered, release };
}

beforeEach(() => {
  now = start;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  directory = mkdtempSync(join(tmpdir(), 'ore-auth-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  try { await instance?.app.close(); } finally {
    instance = undefined;
    rmSync(directory, { recursive: true, force: true });
  }
});

it('renews the same cookie on session checks and API activity, including after restart', async () => {
  const { app } = await open();
  const setup = await post('/api/setup', { password });
  const original = `session=${setup.cookies[0].value}`;
  expectRenewal(setup, original);

  now = start + 29 * day;
  const check = await get('/api/session', original);
  expect(check.json()).toEqual({ authenticated: true, desktop: true });
  expectRenewal(check, original);

  await app.close();
  await open();
  now = start + 58 * day;
  expectRenewal(await get('/api/application/appearance', original), original);

  now += 30 * day;
  const expired = await get('/api/session', original);
  expect(expired.json()).toEqual({ authenticated: false, desktop: true });
  expect(expired.cookies).toEqual([]);
  const denied = await get('/api/application/appearance', original);
  expect(denied.statusCode).toBe(401);
  expect(denied.cookies).toEqual([]);
  const login = await post('/api/login', { password });
  expectRenewal(login, `session=${login.cookies[0].value}`);
});

it('extends a still-valid seven-day session on use and leaves an expired one expired', async () => {
  const { store } = await open();
  const active = await signIn();
  const expired = await signIn('/api/login');
  // Exercise the shorter server deadlines independently of the issued cookie.
  const ageCookie = (cookie: string, days: number) => store.sqlite.prepare('UPDATE sessions SET expires_at = ? WHERE hash = ?')
    .run(start + days * day, sessionHash(cookie.slice('session='.length)));
  ageCookie(active, 7);
  ageCookie(expired, 6);

  now = start + 6 * day;
  expectRenewal(await get('/api/session', active), active);
  expect((await get('/api/session', expired)).json().authenticated).toBe(false);
  now = start + 35 * day;
  expectRenewal(await get('/api/application/appearance', active), active);
});

it('keeps public reads and rejected origins from refreshing the cookie', async () => {
  await open();
  const session = await signIn();
  now = start + 29 * day;
  expect((await get('/api/localization', session)).cookies).toEqual([]);
  const denied = await post('/api/logout', {}, session, 'http://unrelated.example');
  expect(denied.statusCode).toBe(403);
  expect(denied.cookies).toEqual([]);

  now += day;
  expect((await get('/api/session', session)).json().authenticated).toBe(false);
});

it('rejects bearer tokens retained from the plaintext LAN release', async () => {
  const { store } = await open();
  const current = await signIn();
  const previous = 'synthetic-previous-owner-session';
  store.sqlite.prepare('INSERT INTO sessions (hash, expires_at) VALUES (?, ?)')
    .run(createHash('sha256').update(previous).digest('hex'), start + day);
  const oldCookie = `session=${previous}`;
  expect((await get('/api/session', oldCookie)).json().authenticated).toBe(false);
  expect((await get('/api/application/appearance', oldCookie)).statusCode).toBe(401);
  expectRenewal(await get('/api/application/appearance', current), current);
});

it('limits pre-login exceptions to the registered route and method', async () => {
  const { app } = await open();
  // A more specific route in the language namespace must not inherit the
  // public language-pack reader's permission. The same holds for new verbs.
  app.get('/api/localization/review', async () => ({ reviewed: true }));
  app.put('/api/session', async () => ({ updated: true }));
  const session = await signIn();
  expect((await get('/api/localization/en')).statusCode).toBe(200);
  expect((await get('/api/session')).json().authenticated).toBe(false);
  expect((await get('/api/localization/review')).statusCode).toBe(401);
  expect((await get('/api/localization/review', session)).json()).toEqual({ reviewed: true });
  const update = (cookie: string) => app.inject({ method: 'PUT', url: '/api/session',
    headers: { host: 'localhost', origin: 'http://localhost', cookie }, payload: {} });
  expect((await update('')).statusCode).toBe(401);
  expect((await update(session)).json()).toEqual({ updated: true });
  expect((await get('/api/unknown')).statusCode).toBe(401);
  expect((await get('/api/unknown', session)).statusCode).toBe(404);
});

it('preserves the Secure attribute when refreshing a cookie in HTTPS mode', async () => {
  await open(true);
  const local = await post('/api/session', {}, '', 'https://localhost');
  expect(local.json()).toEqual({ desktop: true, authenticated: true });
  expect(local.cookies[0].secure).toBe(true);
  const setup = await post('/api/setup', { password }, '', 'https://localhost');
  expect(setup.statusCode).toBe(200);
  const session = `session=${setup.cookies[0].value}`;
  now += day;
  const refreshed = await get('/api/session', session);
  expectRenewal(refreshed, session);
  expect(refreshed.cookies[0].secure).toBe(true);
});

it.each(['sign-out', 'wipe'] as const)('never resends a revoked cookie from an in-flight response after %s', async revoke => {
  const { app } = await open();
  const { entered, release } = holdRead(app);
  const session = await signIn();
  const other = await signIn('/api/login');
  now += day;
  const pending = get('/api/delayed-read', session);
  try {
    await entered;
    if (revoke === 'sign-out') {
      const signedOut = await post('/api/logout', {}, session);
      expect(signedOut.statusCode).toBe(200);
      expect(signedOut.cookies).toEqual([expect.objectContaining({ name: 'session', value: '', maxAge: 0 })]);
    } else {
      const preview = await get('/api/data/wipe-preview', other);
      expect(preview.statusCode).toBe(200);
      const { digest, token } = preview.json<{ digest: string; token: string }>();
      const wiped = await post('/api/data/wipe', { digest, token, requestId: randomUUID(), overwrite: true }, other);
      expectRenewal(wiped, other);
    }
    expect((await get('/api/session', session)).json().authenticated).toBe(false);
    expectRenewal(await get('/api/session', other), other);
  } finally { release(); }
  const completed = await pending;
  expect(completed.statusCode).toBe(200);
  expect(completed.cookies).toEqual([]);
});

it('keeps the cookie and server deadline aligned when a response takes time', async () => {
  const { app } = await open();
  const { entered, release } = holdRead(app);
  const session = await signIn();
  now += 29 * day;
  const pending = get('/api/delayed-read', session);
  try { await entered; now += 3_000; }
  finally { release(); }
  expect((await pending).cookies).toEqual([expect.objectContaining({ name: 'session', maxAge: 2_591_997 })]);
  now = start + 59 * day;
  expect((await get('/api/session', session)).json().authenticated).toBe(false);
});

it('renews on the event stream handshake while outbound events leave inactivity in effect', async () => {
  const { app, coordinator } = await open();
  const session = await signIn();
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const observer = new AbortController();
  now += day;
  try {
    const response = await fetch(`${address}/api/events`, { headers: { cookie: session }, signal: observer.signal });
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([expect.stringContaining(`${session}; Max-Age=2592000`)]);
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(': connected');
    now += 29 * day;
    coordinator.changed();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('data:');
    now += day;
    coordinator.changed();
    expect((await reader.read()).done).toBe(true);
    expect((await get('/api/session', session)).json().authenticated).toBe(false);
  } finally { observer.abort(); }
});

it('opens an origin-checked loopback session without a password and gates phone access', async () => {
  const { app } = await open();
  expect((await post('/api/session', {}, '', 'https://elsewhere.example')).statusCode).toBe(403);
  const forged = await app.inject({ method: 'POST', url: '/api/session', remoteAddress: '192.168.1.8',
    headers: { host: 'localhost', origin: 'http://localhost', 'x-forwarded-for': '127.0.0.1' }, payload: {} });
  expect(forged.cookies).toHaveLength(0);
  const local = await post('/api/session', {});
  expect(local.json()).toMatchObject({ authenticated: true, desktop: true });
  const cookie = 'session=' + local.cookies[0].value;
  expectRenewal(await get('/api/application/appearance', cookie), cookie);
  expect((await post('/api/login', { password })).statusCode).toBe(401);
  const status = await get('/api/application/lan', cookie);
  expect(status.json()).toMatchObject({ passwordSet: false });
  const update = await app.inject({ method: 'PUT', url: '/api/application/lan', headers: { host: 'localhost', origin: 'http://localhost', cookie },
    payload: { ...status.json().settings, revision: status.json().revision, enabled: true } });
  expect(update.statusCode).toBe(409);
  expect(update.json().code).toBe('password_required');
  expect((await get('/api/application/lan', cookie)).json().settings.enabled).toBe(false);
});

it('keeps manual HTTPS loopback passwordless but never trusts a remote peer, a nonlocal Host or a forwarded address', async () => {
  const { app } = await open(true);
  const request = (host: string, remoteAddress: string, cookie = '', url = '/api/session', payload = {}) => app.inject({
    method: 'POST', url, remoteAddress, payload, headers: { host, origin: 'https://' + host, cookie, 'x-forwarded-for': '127.0.0.1' },
  });
  const desktop = await request('[::1]:3000', '::1');
  expect(desktop.json()).toEqual({ desktop: true, authenticated: true });
  const local = 'session=' + desktop.cookies[0].value;
  for (const [host, peer] of [['localhost', '192.168.1.4'], ['ore.local', '127.0.0.1'], ['ore.local', '192.168.1.4']]) {
    const result = await request(host, peer, local);
    expect(result.json()).toEqual({ desktop: false, authenticated: false });
    expect(result.cookies).toHaveLength(0);
    expect((await request(host, peer, '', '/api/setup', { password })).statusCode).toBe(403);
    expect((await request(host, peer, '', '/api/login', { password })).statusCode).toBe(401);
  }
  expect((await request('localhost', '127.0.0.1', local, '/api/setup', { password })).statusCode).toBe(200);
  expect((await request('ore.local', '192.168.1.4', local)).json().authenticated).toBe(false);
  const remote = await request('ore.local', '192.168.1.4', '', '/api/login', { password });
  expect(remote.cookies[0].secure).toBe(true);
  expect((await request('ore.local', '192.168.1.4', 'session=' + remote.cookies[0].value)).json()).toEqual({ desktop: false, authenticated: true });
});

it('preserves an existing owner and all local sessions through concurrent password replacement and restart', async () => {
  const { app, store } = await open();
  const old = await signIn();
  const identity = () => store.sqlite.prepare('SELECT salt FROM owners').pluck().get();
  const original = identity();
  const desktop = async () => 'session=' + (await post('/api/session', {})).cookies[0].value;
  const first = await desktop(), second = await desktop();
  const status = (await get('/api/application/lan', first)).json();
  expect(status.passwordSet).toBe(true);
  const replace = (value: string, cookie = first, origin = 'http://localhost') => app.inject({
    method: 'PUT', url: '/api/application/password', headers: { host: 'localhost', origin, cookie },
    payload: { password: value, passwordRevision: status.passwordRevision },
  });
  expect((await replace('short')).statusCode).toBe(400);
  expect((await replace(password, '')).statusCode).toBe(401);
  expect((await replace(password, first, 'http://unrelated.example')).statusCode).toBe(403);
  store.sqlite.exec("CREATE TEMP TRIGGER fail_revoke BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'fixture'); END");
  expect((await replace('rollback-password')).statusCode).toBe(500);
  store.sqlite.exec('DROP TRIGGER fail_revoke');
  expectRenewal(await get('/api/application/appearance', old), old);
  expect((await post('/api/login', { password })).statusCode).toBe(200);
  const values = ['first-replacement', 'second-replacement'];
  const saved = await Promise.all(values.map(value => replace(value)));
  expect(saved.map(r => r.statusCode).sort()).toEqual([200, 409]);
  const winner = values[saved.findIndex(r => r.statusCode === 200)];
  for (const response of saved) {
    expect(response.body).not.toContain(winner);
    expect(response.body).not.toContain(original);
  }
  expect(identity()).toBe(original);
  expect((await get('/api/application/appearance', old)).statusCode).toBe(401);
  expect((await post('/api/login', { password })).statusCode).toBe(401);
  expect((await replace('stale-password')).statusCode).toBe(409);
  await app.close();
  await open();
  for (const cookie of [first, second]) expectRenewal(await get('/api/application/appearance', cookie), cookie);
  expect((await post('/api/login', { password: winner })).statusCode).toBe(200);
  expect((await post('/api/login', { password })).statusCode).toBe(401);
});

it('rejects a remote write still in prehandling when the password changes', async () => {
  const { app } = await open(true);
  let entered!: () => void, resume!: () => void;
  const paused = new Promise<void>(resolve => { entered = resolve; });
  const wait = new Promise<void>(resolve => { resume = resolve; });
  const save = vi.fn(async () => ({ saved: true }));
  app.put('/api/delayed-command', { preHandler: async () => { entered(); await wait; } }, save);
  const origin = 'https://localhost';
  const desktop = await post('/api/session', {}, '', origin);
  const cookie = 'session=' + desktop.cookies[0].value;
  await post('/api/setup', { password }, cookie, origin);
  const remote = await post('/api/login', { password }, '', origin);
  const pending = app.inject({ method: 'PUT', url: '/api/delayed-command', remoteAddress: '192.168.1.4',
    headers: { host: 'ore.local', origin: 'https://ore.local', cookie: 'session=' + remote.cookies[0].value }, payload: {} });
  try {
    await paused;
    const { passwordRevision } = (await get('/api/application/lan', cookie)).json();
    const changed = await app.inject({ method: 'PUT', url: '/api/application/password', headers: { host: 'localhost', origin, cookie },
      payload: { passwordRevision, password: 'replacement-password' } });
    expect(changed.statusCode).toBe(200);
  } finally { resume(); }
  expect((await pending).statusCode).toBe(401);
  expect(save).not.toHaveBeenCalled();
});
