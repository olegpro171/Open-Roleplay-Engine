// Published as a standalone ore.mjs beside the database. Only Node built-ins
// are available here, including when the desktop app runs a cached plugin.
import { readFileSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';

function endpoint() {
  try {
    const { port, token } = JSON.parse(readFileSync(new URL('./endpoint.json', import.meta.url), 'utf8'));
    if (typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535 &&
        typeof token === 'string' && token.length > 0 && !/[\r\n]/.test(token)) return { port, token };
  } catch { /* An absent endpoint means ORE is offline or the connector is disabled. */ }
}

// Match the ORE stdio transport limit. Never expose a partial reply on stdout
// or complete a truncated message with bytes from the next TCP session.
const maxBytes = 32_000_000;
function lines(receive: (line: string) => void, fail: () => void) {
  let parts: Buffer[] = [];
  let size = 0;
  return (chunk: Buffer) => {
    let offset = 0;
    while (offset < chunk.length) {
      const end = chunk.indexOf(10, offset);
      const part = chunk.subarray(offset, end < 0 ? chunk.length : end);
      size += part.length;
      if (size > maxBytes) return fail();
      parts.push(part);
      if (end < 0) break;
      const line = Buffer.concat(parts, size).toString('utf8');
      parts = [];
      size = 0;
      receive(line);
      offset = end + 1;
    }
  };
}

type Id = string | number;
function isId(value: unknown): value is Id {
  return typeof value === 'string' || Number.isSafeInteger(value);
}

function supportsToolUpdates(result: unknown) {
  if (!result || typeof result !== 'object' || !('capabilities' in result)) return false;
  const { capabilities } = result;
  if (!capabilities || typeof capabilities !== 'object' || !('tools' in capabilities)) return false;
  const { tools } = capabilities;
  return Boolean(tools && typeof tools === 'object' && 'listChanged' in tools && tools.listChanged === true);
}

function packet(line: string) {
  try {
    const value: unknown = JSON.parse(line);
    if (!value || typeof value !== 'object' || !('jsonrpc' in value) || value.jsonrpc !== '2.0') return;
    const id = 'id' in value ? value.id : undefined;
    if (id !== undefined && !isId(id)) return;
    const method = 'method' in value ? value.method : undefined;
    if (method !== undefined && typeof method !== 'string') return;
    const params = 'params' in value ? value.params : undefined;
    const cancel = method === 'notifications/cancelled' && params && typeof params === 'object' && 'requestId' in params
      ? params.requestId : undefined;
    const result = 'result' in value ? value.result : undefined;
    const version = result && typeof result === 'object' && 'protocolVersion' in result ? result.protocolVersion : undefined;
    return { line, id, method, cancel: isId(cancel) ? cancel : undefined, version: typeof version === 'string' ? version : undefined,
      toolUpdates: supportsToolUpdates(result) };
  } catch { return; }
}
type Packet = NonNullable<ReturnType<typeof packet>>;

function reject(id: Id, outcome: 'unknown' | 'unsent') {
  const error = outcome === 'unknown'
    ? { code: -32070, message: 'ORE disconnected. Outcome unknown. Check saved state before retrying. Do not repeat paid work.' }
    : { code: -32071, message: 'ORE unavailable or access disabled. Request not sent.' };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error }) + '\n');
}

// Only a successful MCP negotiation may cross sessions. Newer clients with
// self-contained requests need no initialize exchange.
let negotiation: { id: Id; line: string; version: string; toolUpdates: boolean } | undefined;
let initialized = false;
let current: Session | undefined;
let lastAttempt: { token: string; retryAt: number } | undefined;

class Session {
  readonly socket: Socket;
  private readonly deadline: NodeJS.Timeout;
  private phase: 'authenticating' | 'initializing' | 'ready' = 'authenticating';
  private waiting: Packet[] = [];
  private queuedBytes = 0;
  // Once submitted, keep only IDs, never a replayable copy of a tool call.
  private pending = new Set<Id>();
  private opening?: { id: Id; line: string };

  constructor({ port, token }: NonNullable<ReturnType<typeof endpoint>>) {
    const socket = createConnection({ host: '127.0.0.1', port });
    this.socket = socket;
    socket.once('connect', () => socket.write(token + '\n'));
    socket.once('error', () => this.disconnect());
    socket.once('close', () => {
      clearTimeout(this.deadline);
      this.disconnect();
    });
    socket.once('end', () => this.disconnect());
    this.deadline = setTimeout(() => this.disconnect(), 5000);
    socket.on('data', lines(line => this.receive(line), () => this.disconnect()));
    socket.on('drain', () => { if (current === this) process.stdin.resume(); });
  }

  private disconnect() {
    if (current !== this) return;
    current = undefined;
    this.socket.destroy();
    for (const id of this.pending) reject(id, 'unknown');
    for (const { id, method } of this.waiting) if (id !== undefined && method) reject(id, 'unsent');
    process.stdin.resume();
  }

  send(message: Packet) {
    const { id, method, line, cancel } = message;
    if (cancel !== undefined) {
      // An aborted MCP call may never get a reply. If it's still local,
      // discard it before it can start work on the new server.
      if (this.phase !== 'ready') {
        this.waiting = this.waiting.filter(request => request.id !== cancel);
        return;
      }
      this.pending.delete(cancel);
    }
    if (this.phase !== 'ready') {
      this.queuedBytes += Buffer.byteLength(line) + 1;
      this.waiting.push(message);
      if (this.queuedBytes > maxBytes) this.disconnect();
      return;
    }
    if (id !== undefined && method) {
      this.pending.add(id);
      if (method === 'initialize') this.opening = { id, line };
    }
    if (!this.socket.write(line + '\n')) process.stdin.pause();
  }

  private ready() {
    this.phase = 'ready';
    clearTimeout(this.deadline);
    for (const message of this.waiting) this.send(message);
    this.waiting = [];
  }

  private receive(line: string) {
    if (current !== this) return;
    if (this.phase === 'authenticating') {
      if (line !== 'OK') return this.disconnect();
      if (!negotiation) return this.ready();
      this.phase = 'initializing';
      this.socket.write(negotiation.line + '\n');
      return;
    }
    const response = packet(line);
    if (!response) return this.disconnect();
    const { id, method, version } = response;
    if (this.phase === 'initializing') {
      if (!negotiation || method !== undefined || id !== negotiation.id || version !== negotiation.version) return this.disconnect();
      if (initialized) this.socket.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      // The desktop session outlives ORE. A compatible server restart can
      // change the available actions and schemas without a new client handshake.
      if (initialized && negotiation.toolUpdates && response.toolUpdates) {
        process.stdout.write('{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n');
      }
      return this.ready();
    }
    if (id !== undefined && method === undefined) {
      this.pending.delete(id);
      if (this.opening?.id === id) {
        if (version) negotiation = { ...this.opening, version, toolUpdates: response.toolUpdates };
        this.opening = undefined;
      }
    }
    if (!process.stdout.write(line + '\n')) this.socket.pause();
  }
}

function submit(line: string) {
  const message = packet(line);
  if (!message) return;
  const { id, method } = message;
  if (method === 'notifications/initialized') initialized = true;
  if (!current) {
    // Reconnect on demand. Never park commands until access is granted.
    if (id === undefined || !method) return;
    const address = endpoint();
    // Limit attempts against a stale listener without delaying a fresh grant.
    if (!address || (lastAttempt?.token === address.token && performance.now() < lastAttempt.retryAt)) return reject(id, 'unsent');
    lastAttempt = { token: address.token, retryAt: performance.now() + 1000 };
    current = new Session(address);
  }
  current.send(message);
}

function stop() {
  current?.socket.destroy();
  current = undefined;
  process.stdin.destroy();
}
function fail() {
  process.exitCode = 1;
  stop();
}
process.stdout.on('drain', () => current?.socket.resume());
process.stdout.once('error', fail);
process.stdin.once('error', fail);
process.stdin.once('end', stop);
process.stdin.once('close', stop);
process.stdin.on('data', lines(submit, fail));
