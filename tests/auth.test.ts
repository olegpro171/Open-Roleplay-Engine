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
  expect(check.json()).toEqual({ setupRequired: false, authenticated: true, desktop: true });
  expectRenewal(check, original);

  await app.close();
  await open();
  now = start + 58 * day;
  expectRenewal(await get('/api/application/appearance', original), original);

  now += 30 * day;
  const expired = await get('/api/session', original);
  expect(expired.json()).toEqual({ setupRequired: false, authenticated: false, desktop: true });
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
