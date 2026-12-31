import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatGPTAuth } from '../src/server/chatgpt-auth.js';
import { ChatGPTLoginMock } from './chatgpt-login.js';

let auth: ChatGPTAuth;
let mock: ChatGPTLoginMock;
let directory: string;
let database: string;
const signal = new AbortController().signal;
const credentialsFile = () => database + '.chatgpt/credentials.json';

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'ore-chatgpt-'));
  database = join(directory, 'test.sqlite');
  auth = new ChatGPTAuth(database, 'owner');
  mock = new ChatGPTLoginMock().install();
});
afterEach(() => {
  auth.close();
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

async function login(accountId?: string) {
  const attempt = await auth.start(accountId);
  const response = await mock.finish(attempt.url);
  expect(response.status).toBe(200);
  expect(await response.text()).not.toContain('access-token');
  expect(auth.status()).toMatchObject({ state: 'complete', attemptId: attempt.attemptId });
  return auth.status().accountId!;
}

it('registers once, verifies the callback and resumes only for the same local owner', async () => {
  const { url, attemptId } = await auth.start();
  const request = new URL(url);
  const parameters = request.searchParams;
  expect(request.origin + request.pathname).toBe('https://auth.openai.com/api/accounts/authorize');
  expect(Object.fromEntries(parameters)).toMatchObject({
    client_id: 'dynamic_agent_client', agent_name_hint: 'Open Roleplay Engine', code_challenge_method: 'S256',
    ext_agent_host_id: expect.stringMatching(/^urn:uuid:/), resource: 'https://api.openai.com/v1',
    redirect_uri: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/),
  });
  expect(parameters.get('scope')?.split(' ').sort()).toEqual(mock.scope.split(' ').sort());
  expect((await mock.finish(url, { state: 'wrong' })).status).toBe(400);
  expect(mock.exchanges).toEqual([]);
  expect(auth.status()).toMatchObject({ state: 'pending', attemptId });
  expect((await mock.finish(url)).status).toBe(200);
  expect(mock.exchanges).toHaveLength(1);
  const exchange = Object.fromEntries(mock.exchanges[0]);
  expect(exchange).toEqual({
    client_id: mock.client, code: 'authorization-code', grant_type: 'authorization_code',
    code_verifier: expect.any(String), redirect_uri: parameters.get('redirect_uri'), resource: 'https://api.openai.com/v1',
  });
  expect(createHash('sha256').update(exchange.code_verifier).digest('base64url')).toBe(parameters.get('code_challenge'));
  const id = auth.status().accountId!;
  expect(auth.accounts()).toEqual([{ id, label: expect.stringContaining('reader@example.org'), signedIn: true }]);
  expect(await auth.token(id, signal)).toBe('access-token');
  if (process.platform !== 'win32') expect(statSync(credentialsFile()).mode & 0o777).toBe(0o600);
  auth.close();
  auth = new ChatGPTAuth(database, 'other-owner');
  expect(auth.accounts()).toEqual([]);
  await expect(auth.token(id, signal)).rejects.toMatchObject({ code: 'chatgpt_sign_in_required' });
  auth.close();
  auth = new ChatGPTAuth(database, 'owner');
  expect(await auth.token(id, signal)).toBe('access-token');
  await auth.signOut(id);
  expect(Object.fromEntries(mock.revocation[0])).toEqual({ token: 'refresh-token', token_type_hint: 'refresh_token', client_id: mock.client });
  expect(readFileSync(credentialsFile(), 'utf8')).not.toMatch(/access-token|refresh-token|identity/);
  const again = await auth.start(id);
  const next = new URL(again.url).searchParams;
  expect(next.get('client_id')).toBe(mock.client);
  expect(next.has('agent_name_hint')).toBe(false);
  expect(next.get('ext_agent_host_id')).toBe(parameters.get('ext_agent_host_id'));
  for (const name of ['nonce', 'state', 'code_challenge']) expect(next.get(name)).not.toBe(parameters.get(name));
  expect((await mock.finish(again.url)).status).toBe(200);
  expect(auth.status().accountId).toBe(id);
});

it.each([
  ['issuer', { iss: 'https://invalid.example' }],
  ['audience', { aud: 'other-client' }],
  ['expiry', { exp: 0 }],
  ['nonce', { nonce: 'other' }],
  ['signature', {}],
] as const)('rejects invalid ID token %s and keeps credentials out of errors', async (field, claims) => {
  mock.claims = claims;
  mock.invalidateSignature = field === 'signature';
  const response = await mock.finish((await auth.start()).url);
  expect(response.status).toBe(400);
  expect(await response.text()).not.toMatch(/access-token|refresh-token|authorization-code/);
  expect(auth.accounts()).toEqual([]);
  expect(auth.status().state).toBe('failed');
});

it('keeps separate registrations for a shared email and rejects a different subject or client on reconnect', async () => {
  const first = await login();
  mock.client = 'oaiapp_second';
  const second = await login();
  expect(first).not.toBe(second);
  expect(auth.accounts()[0].label).not.toBe(auth.accounts()[1].label);
  await auth.signOut(first);
  expect(await auth.token(second, signal)).toBe('access-token');
  const mismatch = await auth.start(first);
  expect((await mock.finish(mismatch.url, { client_id: mock.client })).status).toBe(400);
  expect(mock.exchanges).toHaveLength(2);
  mock.client = 'oaiapp_synthetic';
  mock.claims = { sub: 'unexpected' };
  expect((await mock.finish((await auth.start(first)).url)).status).toBe(400);
  await expect(auth.token(first, signal)).rejects.toMatchObject({ code: 'chatgpt_sign_in_required' });
});

it('denied consent never exchanges a code and a missing direct grant cannot authorize inference', async () => {
  const attempt = await auth.start();
  expect((await mock.finish(attempt.url, { error: 'access_denied' })).status).toBe(400);
  expect(mock.exchanges).toEqual([]);
  mock.scope = 'openid resource.invoke';
  expect((await mock.finish((await auth.start()).url)).status).toBe(400);
  const [account] = auth.accounts();
  expect(account.signedIn).toBe(false);
  await expect(auth.token(account.id, signal)).rejects.toMatchObject({ status: 409 });
  const next = new URL((await auth.start(account.id)).url).searchParams;
  expect(next.get('client_id')).toBe(mock.client);
  expect(next.get('prompt')).toBe('consent');
});

it('shares a refresh, lets one observer cancel and persists the replacement pair together', async () => {
  mock.expiresIn = 30;
  const id = await login();
  const cancel = new AbortController();
  const first = auth.token(id, cancel.signal);
  const second = auth.token(id, signal);
  cancel.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  expect(await second).toBe('new-access');
  expect(mock.exchanges).toHaveLength(2);
  expect(Object.fromEntries(mock.exchanges[1])).toEqual({
    client_id: mock.client, resource: 'https://api.openai.com/v1', grant_type: 'refresh_token', refresh_token: 'refresh-token',
  });
  auth.close();
  auth = new ChatGPTAuth(database, 'owner');
  expect(await auth.token(id, signal)).toBe('new-access');
  await auth.signOut(id);
  expect(mock.revocation[0].get('token')).toBe('new-refresh');
});

const connectionError = (code: string) => async () => {
  throw new TypeError('fetch failed', { cause: Object.assign(new Error('private refresh-token'), { code }) });
};

it.each([
  ['connection', connectionError('private'), 'chatgpt.refresh_connection'],
  ['DNS', connectionError('ENOTFOUND'), 'chatgpt.refresh_dns'],
  ['refused connection', connectionError('ECONNREFUSED'), 'chatgpt.refresh_refused'],
  ['reset connection', connectionError('ECONNRESET'), 'chatgpt.refresh_reset'],
  ['connection timeout', connectionError('UND_ERR_CONNECT_TIMEOUT'), 'chatgpt.refresh_timeout'],
  ['gateway timeout', async () => new Response('private', { status: 504 }), 'chatgpt.refresh_http_timeout'],
  ['timeout', async () => { throw new DOMException('private refresh-token', 'TimeoutError'); }, 'chatgpt.refresh_timeout'],
  ['invalid JSON', async () => new Response('private refresh-token'), 'chatgpt.refresh_invalid'],
  ['missing tokens', async () => Response.json({ access_token: 'private' }), 'chatgpt.refresh_invalid'],
  ['rate limit', async () => new Response('private', { status: 429 }), 'chatgpt.refresh_rate_limit'],
  ['unknown rejection', async () => Response.json({ error: { code: 'private' } }, { status: 401 }), 'chatgpt.refresh_http'],
  ['server error', async () => Response.json({ error: 'invalid_grant' }, { status: 502 }), 'chatgpt.refresh_service'],
] as const)('reports a safe renewal diagnostic for %s and retains the session', async (_, refresh, key) => {
  mock.expiresIn = 30;
  const id = await login();
  const before = readFileSync(credentialsFile());
  mock.refresh = refresh;
  const failure = await auth.token(id, signal).catch((error: unknown) => error);
  expect(failure).toMatchObject({ code: 'chatgpt_auth_failed', status: 409, localized: { key } });
  expect(JSON.stringify(failure)).not.toMatch(/private|refresh-token|access-token/);
  expect(readFileSync(credentialsFile())).toEqual(before);
  expect(auth.accounts()[0].signedIn).toBe(true);
  expect(mock.exchanges).toHaveLength(2);
});

it('retains credentials on temporary failures and clears them after a terminal refresh rejection', async () => {
  mock.expiresIn = 30;
  const id = await login();
  mock.refresh = async () => new Response('temporary failure refresh-token', { status: 503 });
  await expect(auth.token(id, signal)).rejects.toMatchObject({ code: 'chatgpt_auth_failed' });
  expect(auth.accounts()[0].signedIn).toBe(true);
  mock.refresh = async () => Response.json({ error: 'invalid_grant' }, { status: 400 });
  await expect(auth.token(id, signal)).rejects.toMatchObject({ code: 'chatgpt_sign_in_required' });
  expect(auth.accounts()[0].signedIn).toBe(false);
});

it('blocks new token access on sign-out and revokes the rotating token even when refresh is in progress', async () => {
  mock.expiresIn = 30;
  const id = await login();
  const reading = auth.token(id, signal);
  const leaving = auth.signOut(id);
  await expect(auth.token(id, signal)).rejects.toMatchObject({ code: 'chatgpt_sign_in_required' });
  await expect(reading).rejects.toMatchObject({ code: 'chatgpt_sign_in_required' });
  await leaving;
  expect(mock.revocation[0].get('token')).toBe('new-refresh');
  expect(auth.accounts()[0].signedIn).toBe(false);
});

it('reports an unconfirmed revocation after local sign-out', async () => {
  const id = await login();
  mock.revokeStatus = 503;
  await expect(auth.signOut(id)).rejects.toMatchObject({ code: 'chatgpt_revocation_failed' });
  expect(mock.revocation).toHaveLength(2);
  expect(auth.accounts()[0].signedIn).toBe(false);
});

it('closes superseded and cancelled callbacks without disturbing the newest attempt', async () => {
  const older = await auth.start();
  const current = await auth.start();
  auth.cancel(older.attemptId);
  expect(auth.status()).toMatchObject({ state: 'pending', attemptId: current.attemptId });
  await expect(mock.finish(older.url)).rejects.toThrow();
  auth.cancel(current.attemptId);
  expect(auth.status().state).toBe('idle');
  await expect(mock.finish(current.url)).rejects.toThrow();
  expect(mock.exchanges).toEqual([]);
});

it('recovers an expired sign-in code with fresh PKCE while retaining the issued client ID', async () => {
  const first = await auth.start();
  mock.expiredCode = true;
  const redirect = await mock.finish(first.url);
  expect(redirect.status).toBe(303);
  const next = new URL(redirect.headers.get('location')!);
  expect(next.searchParams.get('client_id')).toBe(mock.client);
  expect(next.searchParams.has('agent_name_hint')).toBe(false);
  expect(next.searchParams.get('code_challenge')).not.toBe(new URL(first.url).searchParams.get('code_challenge'));
  expect((await mock.finish(first.url)).status).toBe(400);
  mock.expiredCode = false;
  expect((await mock.finish(next.href, { code: 'new-code' })).status).toBe(200);
  expect(mock.exchanges.map(form => form.get('code'))).toEqual(['authorization-code', 'new-code']);
  expect(auth.status()).toMatchObject({ state: 'complete', attemptId: first.attemptId });
});

it('invalidates only the rejected access token and retains the registration after restart', async () => {
  mock.expiresIn = 30;
  const id = await login();
  expect(await auth.token(id, signal)).toBe('new-access');
  auth.invalidate(id, 'access-token');
  expect(await auth.token(id, signal)).toBe('new-access');
  auth.invalidate(id, 'new-access');
  expect(auth.accounts()[0].signedIn).toBe(true);
  mock.refresh = async () => Response.json({ error: 'refresh_token_invalidated' }, { status: 401 });
  await expect(auth.token(id, signal)).rejects.toMatchObject({ code: 'chatgpt_sign_in_required' });
  auth.close();
  auth = new ChatGPTAuth(database, 'owner');
  expect(auth.accounts()).toEqual([expect.objectContaining({ id, signedIn: false })]);
  expect(new URL((await auth.start(id)).url).searchParams.get('client_id')).toBe(mock.client);
});

it('preserves a rotating renewal when an older request fails during refresh', async () => {
  mock.expiresIn = 30;
  const id = await login();
  const pending = auth.token(id, signal);
  auth.invalidate(id, 'access-token');
  await expect(pending).resolves.toBe('new-access');
  auth.close();
  auth = new ChatGPTAuth(database, 'owner');
  expect(await auth.token(id, signal)).toBe('new-access');
  await auth.signOut(id);
  expect(mock.revocation[0].get('token')).toBe('new-refresh');
});
