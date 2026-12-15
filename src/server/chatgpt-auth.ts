import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import type { ChatGPTAccounts } from '../shared/chatgpt.js';
import { englishPack, message, russianPack } from '../shared/localization.js';
import {
  authFailed, authorization, completeAuthorization, registrationSchema, renew, revoke, signInRequired, type Registration,
} from './chatgpt-oauth.js';

const saved = z.object({
  version: z.literal(1), owner: z.string(), hostId: z.uuid(), accounts: z.array(registrationSchema),
});
type State = z.infer<typeof saved>;
type Status = Omit<ChatGPTAccounts, 'accounts'>;

// A cancelled request must stop waiting immediately, without discarding a
// replacement refresh token that other branches or later requests will need.
function waitForRefresh(refresh: Promise<void>, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    refresh.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** The Store holds the installation's exclusive database lease while this service runs. */
export class ChatGPTAuth {
  private readonly directory: string;
  private readonly file: string;
  private state: State;
  private readonly shutdown = new AbortController();
  private readonly refreshing = new Map<string, Promise<void>>();
  private readonly signingOut = new Map<string, Promise<void>>();
  private login: Status = { state: 'idle' };
  private stopLogin?: () => void;

  constructor(databasePath: string, ownerIdentity: string) {
    this.directory = resolve(databasePath + '.chatgpt');
    this.file = join(this.directory, 'credentials.json');
    const owner = createHash('sha256').update(ownerIdentity).digest('hex');
    this.state = { version: 1, owner, hostId: randomUUID(), accounts: [] };
    if (existsSync(this.file)) {
      try {
        const record = saved.parse(JSON.parse(readFileSync(this.file, 'utf8')));
        // Reusing a path after removing its database must not inherit authorization.
        if (record.owner === owner) this.state = record;
      } catch { throw authFailed(); }
    }
  }

  private commit(next: State) {
    const temporary = this.file + '.' + randomUUID() + '.tmp';
    try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      writeFileSync(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600, flush: true });
      renameSync(temporary, this.file);
      this.state = next;
    } catch {
      try { rmSync(temporary, { force: true }); } catch { /* keep the error credential-free */ }
      throw authFailed();
    }
  }

  private get(id: string) { return this.state.accounts.find(account => account.id === id); }
  private save(account: Registration) {
    const accounts = [...this.state.accounts];
    const index = accounts.findIndex(({ id }) => id === account.id);
    if (index < 0) accounts.push(account);
    else accounts[index] = account;
    this.commit({ ...this.state, accounts });
  }

  accounts() {
    return this.state.accounts.map(({ id, email, credentials }) => ({
      id, label: (email ?? 'ChatGPT') + ' · ' + id.slice(0, 8), signedIn: Boolean(credentials) && !this.signingOut.has(id),
    }));
  }

  status(): Status { return { ...this.login }; }

  async start(accountId?: string) {
    const prior = accountId ? this.get(accountId) : undefined;
    if (this.shutdown.signal.aborted || (accountId && (!prior || this.signingOut.has(accountId)))) throw authFailed();
    this.stopLogin?.();
    // Persist the host identifier before opening the authorization page.
    this.commit(this.state);
    const attemptId = randomUUID();
    this.login = { state: 'pending', attemptId, accountId };
    const server = createServer({ requestTimeout: 10000, headersTimeout: 10000 });
    const controller = new AbortController();
    const stop = (status: Status) => {
      if (controller.signal.aborted) return;
      this.login = { ...status, attemptId };
      this.stopLogin = undefined;
      clearTimeout(timer);
      server.close();
      if (status.state === 'idle') server.closeAllConnections();
      controller.abort();
    };
    const timer = setTimeout(() => stop({ state: 'failed' }), 300_000);
    this.stopLogin = () => stop({ state: 'idle' });
    try {
      server.listen({ host: '127.0.0.1', port: 0, signal: controller.signal });
      await once(server, 'listening', { signal: controller.signal });
      server.once('error', () => stop({ state: 'failed' }));
      const address = server.address();
      if (!address || typeof address === 'string') throw authFailed();
      const host = '127.0.0.1:' + address.port;
      const redirect = 'http://' + host + '/auth/callback';
      const hostId = 'urn:uuid:' + this.state.hostId;
      let attempt = authorization(hostId, redirect, prior);
      let claimed = false, retried = false;
      server.on('request', async (request, response) => {
        response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('Referrer-Policy', 'no-referrer');
        response.setHeader('Connection', 'close');
        const pack = /^ru\b/i.test(request.headers['accept-language'] ?? '') ? russianPack : englishPack;
        const params = new URLSearchParams(request.url?.slice('/auth/callback?'.length));
        if (claimed || controller.signal.aborted || request.headers.host !== host || request.method !== 'GET'
          || !request.url?.startsWith('/auth/callback?') || params.getAll('state').length !== 1 || params.get('state') !== attempt.state) {
          response.writeHead(400).end();
          return;
        }
        claimed = true;
        try {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
          const account = await completeAuthorization(params, attempt, prior, signal);
          signal.throwIfAborted();
          if (account.expiredCode) {
            // The code is single-use. Start over with fresh PKCE and the
            // already issued client ID without registering a second client.
            if (retried) throw authFailed();
            retried = true;
            claimed = false;
            attempt = authorization(hostId, redirect, { client: account.client, needsConsent: prior?.needsConsent });
            response.writeHead(303, { Location: attempt.url }).end();
            return;
          }
          const existing = this.state.accounts.find(item => item.client === account.client);
          if (existing && (existing.subject !== account.subject || this.signingOut.has(existing.id))) throw authFailed();
          const id = existing?.id ?? randomUUID();
          // Retain a declined registration for re-consent without displacing a valid session.
          if (account.credentials || !existing?.credentials) this.save({ ...account, id, needsConsent: !account.credentials });
          if (!account.credentials) throw authFailed();
          response.writeHead(200).end(pack.messages['chatgpt.signed_in']);
          stop({ state: 'complete', accountId: id });
        } catch {
          response.writeHead(400).end(pack.messages['chatgpt.auth_failed']);
          stop({ state: 'failed' });
        }
      });
      return { url: attempt.url, attemptId };
    } catch {
      stop({ state: 'failed' });
      throw authFailed();
    }
  }

  cancel(attemptId: string) {
    if (this.login.attemptId === attemptId) this.stopLogin?.();
  }

  private async refresh(account: Registration) {
    if (!account.credentials) throw signInRequired();
    const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(30_000)]);
    let credentials;
    try { credentials = await renew(account.client, account.credentials, signal); }
    catch { throw new AppError(409, 'chatgpt_auth_failed', message('chatgpt.refresh_failed')); }
    // A successful reauthorization wins over an older refresh result.
    if (this.get(account.id) !== account || signal.aborted) return;
    this.save({ ...account, credentials: credentials ?? undefined, needsConsent: credentials === undefined });
  }

  async token(accountId: string, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const account = this.get(accountId);
    if (!account?.credentials || this.signingOut.has(accountId) || this.shutdown.signal.aborted) throw signInRequired();
    if (account.credentials.expiresAt > Date.now() + 60_000) return account.credentials.access;
    let task = this.refreshing.get(accountId);
    if (!task) {
      task = this.refresh(account).finally(() => this.refreshing.delete(accountId));
      this.refreshing.set(accountId, task);
    }
    await waitForRefresh(task, signal);
    signal.throwIfAborted();
    const latest = this.get(accountId)?.credentials;
    if (!latest || latest.expiresAt <= Date.now() || this.signingOut.has(accountId) || this.shutdown.signal.aborted) throw signInRequired();
    return latest.access;
  }

  invalidate(accountId: string, accessToken: string) {
    // A rejected access token says nothing about the renewable grant.
    // Force renewal on the next request, without replaying this one. A
    // refresh already in progress owns the replacement and its outcome.
    const account = this.get(accountId);
    if (account?.credentials?.access !== accessToken || this.signingOut.has(accountId)
      || this.refreshing.has(accountId) || account.credentials.expiresAt <= Date.now()) return;
    this.save({ ...account, credentials: { ...account.credentials, expiresAt: Date.now() } });
  }

  async signOut(accountId: string) {
    if (this.login.accountId === accountId) {
      this.stopLogin?.();
      this.login = { state: 'idle' };
    }
    let task = this.signingOut.get(accountId);
    if (!task) {
      task = this.endSession(accountId).finally(() => this.signingOut.delete(accountId));
      this.signingOut.set(accountId, task);
    }
    await task;
  }

  private async endSession(id: string) {
    // No new users of the session are admitted while a rotating refresh settles.
    await this.refreshing.get(id)?.catch(() => {});
    const account = this.get(id);
    if (!account?.credentials) return;
    const confirmed = await revoke(account.client, account.credentials.refresh, this.shutdown.signal);
    this.save({ ...account, credentials: undefined });
    if (!confirmed) throw new AppError(409, 'chatgpt_revocation_failed', message('chatgpt.revocation_failed'));
  }

  close() {
    this.stopLogin?.();
    this.shutdown.abort();
  }
}
