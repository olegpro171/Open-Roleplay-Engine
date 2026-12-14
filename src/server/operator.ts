import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { join, resolve } from 'node:path';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { message } from '../shared/localization.js';
import { operatorCommandSchema, operatorHistoryLimit, operatorStatusSchema, standardOperatorPermissions, type OperatorStatus } from '../shared/operator.js';
import { prepareDesktop, publishEndpoint, removeEndpoint } from './operator-desktop.js';
import { createOperatorServer, type OperatorHost } from './operator-tools.js';

const saved = operatorCommandSchema.extend({ version: z.literal(1), history: operatorStatusSchema.shape.history });
type State = z.infer<typeof saved>;
type Entry = State['history'][number];
const unavailable = () => new AppError(503, 'operator_unavailable', message('errors.operator_unavailable'));

async function listen(directory: string, host: OperatorHost) {
  const setup = prepareDesktop(directory);
  const token = randomBytes(32).toString('hex');
  const expected = Buffer.from(token + '\n');
  const sockets = new Set<Socket>();
  let closed = false;
  const server = createServer(socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setTimeout(5000, () => socket.destroy());
    // Only the desktop bridge knows this per-listener secret. No HTTP route,
    // browser cookie, launcher argument or plugin manifest contains it.
    let offset = 0;
    const received = Buffer.alloc(expected.length);
    socket.on('data', function authenticate(chunk: Buffer) {
      if (closed || offset + chunk.length > expected.length) { socket.destroy(); return; }
      offset += chunk.copy(received, offset);
      if (offset < expected.length) return;
      if (!timingSafeEqual(received, expected)) { socket.destroy(); return; }
      socket.off('data', authenticate);
      socket.setTimeout(0);
      const transport = new StdioServerTransport(socket, socket, { maxBufferSize: 32_000_000 });
      const disconnect = new AbortController();
      socket.once('close', () => disconnect.abort());
      const session = serveStdio(() => createOperatorServer(host, disconnect.signal), { transport, onerror: () => socket.destroy() });
      socket.once('close', () => { void session.close().catch(() => {}); });
      socket.write('OK\n');
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, resolve);
  });
  function close() {
    closed = true;
    server.close();
    for (const socket of sockets) socket.destroy();
    // A stale descriptor cannot reconnect after its server is gone.
    try { removeEndpoint(directory); } catch { /* overwritten on next enable */ }
  }
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw unavailable();
    publishEndpoint(directory, address.port, token);
    return { setup, close };
  } catch (error) { close(); throw error; }
}

export class Operator {
  private readonly directory: string;
  private readonly file: string;
  private state: State = {
    version: 1, revision: 0, settings: { enabled: false, permissions: { ...standardOperatorPermissions } }, history: [],
  };
  private listener?: Awaited<ReturnType<typeof listen>>;
  private queue = Promise.resolve();
  private invalid = false;
  private stopping = false;
  private readonly active = new Set<Promise<unknown>>();
  private readonly host: OperatorHost;

  constructor(database: string, host: Omit<OperatorHost, 'permissions' | 'record'>) {
    this.directory = resolve(database + '.operator');
    this.file = join(this.directory, 'settings.json');
    const track = async <T>(task: Promise<T>) => {
      this.active.add(task);
      try { return await task; } finally { this.active.delete(task); }
    };
    this.host = {
      ...host,
      execute: command => track(host.execute(command)),
      local: command => track(host.local(command)),
      permissions: () => this.listener && !this.stopping ? this.state.settings.permissions : null,
      record: (action, outcome) => this.record({ action, outcome, at: Date.now() }),
    };
  }

  async start(hasOwner: boolean) {
    if (!existsSync(this.directory)) return;
    try {
      // Discard an interrupted launch's endpoint even if the grant is missing or invalid.
      removeEndpoint(this.directory);
      if (!existsSync(this.file)) return;
      this.state = saved.parse(JSON.parse(readFileSync(this.file, 'utf8')));
      // A fresh database must never inherit an earlier owner's grant.
      if (!hasOwner) {
        this.commit({ ...this.state, revision: this.state.revision + 1, history: [],
          settings: { enabled: false, permissions: { ...standardOperatorPermissions } } });
      } else if (this.state.settings.enabled) {
        this.listener = await listen(this.directory, this.host);
      }
    } catch {
      // Keep the rest of ORE available even when the optional integration fails.
      this.invalid = true;
      console.warn(message('errors.operator_unavailable').fallback);
    }
  }

  status(): OperatorStatus {
    if (this.invalid) throw unavailable();
    const { revision, settings, history } = this.state;
    return { revision, settings, history, setup: this.listener?.setup ?? null };
  }

  private commit(state: State) {
    const temporary = this.file + '.' + randomUUID() + '.tmp';
    try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      writeFileSync(temporary, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
      renameSync(temporary, this.file);
      this.state = state;
    } catch {
      rmSync(temporary, { force: true });
      throw unavailable();
    }
  }

  private record(entry: Entry) {
    const next = { ...this.state, history: [entry, ...this.state.history.slice(0, operatorHistoryLimit - 1)] };
    try { this.commit(next); }
    catch {
      // Never turn an already accepted command into an apparent failure.
      this.state = next;
      console.warn(message('errors.operator_unavailable').fallback);
    }
  }

  clear() {
    if (this.invalid || this.stopping) throw unavailable();
    this.commit({ ...this.state, history: [] });
    return this.status();
  }

  save(value: unknown) {
    const { revision, settings } = operatorCommandSchema.parse(value);
    const task = this.queue.then(async () => {
      if (this.invalid || this.stopping) throw unavailable();
      if (revision !== this.state.revision) throw new AppError(409, 'operator_changed', message('errors.operator_changed'));
      let candidate;
      try {
        if (settings.enabled && !this.listener) {
          mkdirSync(this.directory, { recursive: true, mode: 0o700 });
          candidate = await listen(this.directory, this.host);
        }
        if (this.stopping) throw unavailable();
        this.commit({ ...this.state, revision: revision + 1, settings });
      } catch {
        candidate?.close();
        throw unavailable();
      }
      if (!settings.enabled) this.listener?.close();
      this.listener = settings.enabled ? candidate ?? this.listener : undefined;
      return this.status();
    });
    this.queue = task.then(() => {}, () => {});
    return task;
  }

  async close() {
    this.stopping = true;
    this.listener?.close();
    this.listener = undefined;
    await this.queue;
    await Promise.allSettled(this.active);
  }
}
