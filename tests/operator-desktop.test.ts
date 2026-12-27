import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { prepareDesktop, publishEndpoint, removeEndpoint } from '../src/server/operator-desktop.js';

let directory: string;
let server: Server;
let port: number;
const clients = new Set<ChildProcessWithoutNullStreams>();
const sockets = new Set<Socket>();

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'ORE пишем #1 & %test%! '));
  server = createServer(socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener.');
  port = address.port;
});

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  for (const child of clients) child.kill();
  await new Promise<void>(resolve => server.close(() => resolve()));
  rmSync(directory, { recursive: true, force: true });
});

function reader(input: NodeJS.ReadableStream) {
  const lines = createInterface({ input })[Symbol.asyncIterator]();
  return async () => {
    const next = await lines.next();
    if (next.done) throw new Error('Unexpected end of stream');
    return next.value;
  };
}

function launch({ command, args }: { command: string; args: string[] }, cwd = tmpdir()) {
  const child = spawn(command, args, { cwd });
  clients.add(child);
  const output: Buffer[] = [], errors: Buffer[] = [];
  child.stdout.on('data', data => output.push(data));
  child.stderr.on('data', data => errors.push(data));
  const result = once(child, 'close').then(([code]) => {
    clients.delete(child);
    return { code, output: Buffer.concat(output).toString(), errors: Buffer.concat(errors).toString() };
  });
  return { input: child.stdin, read: reader(child.stdout), result };
}

function acceptConnection() {
  return new Promise<Socket>(resolve => server.once('connection', resolve));
}

it('discovers the cached plugin command without secrets and relays MCP only after the local handshake', async () => {
  const setup = prepareDesktop(directory);
  const token = 'first-private-token';
  publishEndpoint(directory, port, token);
  expect(prepareDesktop(directory)).toEqual(setup);
  const link = new URL(setup.url);
  expect(link.protocol + '//' + link.host + link.pathname).toBe('codex://plugins/ore');
  expect(link.searchParams.get('marketplacePath')).toBe(setup.marketplace);
  const marketplace = JSON.parse(readFileSync(setup.marketplace, 'utf8'));
  const root = resolve(dirname(setup.marketplace), '../..');
  const plugin = join(directory, 'cached plugin');
  cpSync(resolve(root, marketplace.plugins[0].source.path), plugin, { recursive: true });
  expect(readdirSync(plugin).sort()).toEqual(['.codex-plugin', '.mcp.json']);
  const manifest = JSON.parse(readFileSync(join(plugin, '.codex-plugin', 'plugin.json'), 'utf8'));
  expect(manifest.name).toBe(marketplace.plugins[0].name);
  const config = JSON.parse(readFileSync(join(plugin, manifest.mcpServers), 'utf8'));
  expect(config.mcpServers.ore).toEqual({ command: setup.command, args: setup.args });
  expect(JSON.stringify({ setup, marketplace, config, manifest })).not.toContain(token);
  if (process.platform !== 'win32') expect(statSync(join(directory, 'endpoint.json')).mode & 0o777).toBe(0o600);

  const request = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n';
  const notice = '{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n';
  const reply = '{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}\n';
  const channel = acceptConnection();
  const client = launch(config.mcpServers.ore, plugin);
  client.input.write(request);
  const socket = await channel;
  const read = reader(socket);
  expect(await read()).toBe(token);
  socket.write('O');
  socket.write('K\n' + notice);
  expect(await read()).toBe(request.trim());
  socket.write(reply);
  expect(await client.read()).toBe(notice.trim());
  expect(await client.read()).toBe(reply.trim());
  client.input.end();
  expect(await client.result).toEqual({ code: 0, output: notice + reply, errors: '' });
});

const initialize = JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {
  protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' },
} });
const negotiated = '{"jsonrpc":"2.0","id":0,"result":{"protocolVersion":"2025-03-26"}}';
const initialized = '{"jsonrpc":"2.0","method":"notifications/initialized"}';
function call(id: string | number, name: string) {
  return JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: { text: 'private story' } } }) + '\n';
}

async function negotiatedClient(answer = negotiated) {
  const setup = prepareDesktop(directory);
  publishEndpoint(directory, port, 'old-token');
  const channel = acceptConnection();
  const client = launch(setup);
  client.input.write(initialize + '\n');
  const first = await channel;
  const read = reader(first);
  expect(await read()).toBe('old-token');
  first.write('OK\n');
  expect(await read()).toBe(initialize);
  first.write(answer + '\n');
  expect(await client.read()).toBe(answer);
  client.input.write(initialized + '\n');
  expect(await read()).toBe(initialized);
  return { setup, client, first, read };
}

it('invalidates cached discovery after a negotiated reconnect without replaying an unresolved call', async () => {
  const answer = JSON.stringify({ jsonrpc: '2.0', id: 0, result: {
    protocolVersion: '2025-03-26', capabilities: { tools: { listChanged: true } },
  } });
  const { client, first, read } = await negotiatedClient(answer);
  const list = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}';
  client.input.write(list + '\n');
  expect(await read()).toBe(list);
  first.write('{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}\n');
  expect(JSON.parse(await client.read())).toMatchObject({ id: 1 });
  client.input.write(call(2, 'ore_generate'));
  expect(await read()).toBe(call(2, 'ore_generate').trim());
  first.destroy();
  expect(JSON.parse(await client.read())).toMatchObject({ id: 2, error: { code: -32070 } });

  publishEndpoint(directory, port, 'new-token');
  const next = acceptConnection();
  const help = call(3, 'ore_help');
  client.input.write(help);
  const second = await next;
  const receive = reader(second);
  expect(await receive()).toBe('new-token');
  second.write('OK\n');
  expect(await receive()).toBe(initialize);
  second.write(answer + '\n');
  expect(await receive()).toBe(initialized);
  expect(await receive()).toBe(help.trim());
  second.write('{"jsonrpc":"2.0","id":3,"result":{}}\n');
  expect(JSON.parse(await client.read())).toEqual({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
  expect(JSON.parse(await client.read())).toMatchObject({ id: 3 });
  client.input.end();
  expect(await client.result).toMatchObject({ code: 0, errors: '' });
});

it('repeats only negotiation after losing concurrent calls and a partial reply', async () => {
  const { setup, client, first, read } = await negotiatedClient();
  const edit = call('write', 'ore_edit'), generate = call(2, 'ore_generate'), help = call(3, 'ore_help');
  client.input.write(edit + generate + help);
  expect(await read()).toBe(edit.trim());
  expect(await read()).toBe(generate.trim());
  expect(await read()).toBe(help.trim());
  const completed = '{"jsonrpc":"2.0","id":3,"result":{}}';
  removeEndpoint(directory);
  first.end(completed + '\n{"jsonrpc":"2.0","id":2,"result":"truncated');
  expect(await client.read()).toBe(completed);
  for (const id of ['write', 2]) {
    expect(JSON.parse(await client.read())).toMatchObject({ id, error: { message: expect.stringMatching(/Outcome unknown/) } });
  }
  client.input.write(call(4, 'ore_edit'));
  expect(JSON.parse(await client.read())).toMatchObject({ id: 4, error: { message: expect.stringMatching(/Request not sent/) } });

  expect(prepareDesktop(directory)).toEqual(setup);
  publishEndpoint(directory, port, 'new-token');
  const next = acceptConnection();
  const request = call(5, 'ore_read');
  const cancel = '{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":6}}\n';
  client.input.write(call(6, 'ore_generate') + cancel + request);
  const second = await next;
  const readAgain = reader(second);
  expect(await readAgain()).toBe('new-token');
  second.write('OK\n');
  expect(await readAgain()).toBe(initialize);
  second.write(negotiated + '\n');
  expect(await readAgain()).toBe(initialized);
  expect(await readAgain()).toBe(request.trim());
  const reply = '{"jsonrpc":"2.0","id":5,"result":{"text":"Туман"}}';
  second.write(reply + '\n');
  expect(await client.read()).toBe(reply);
  client.input.end();
  const result = await client.result;
  expect(result).toMatchObject({ code: 0, errors: '' });
  expect(result.output).not.toMatch(/truncated|private story|token/);
});

it('withholds queued calls if the new server negotiates an incompatible MCP version', async () => {
  const { client, first, read } = await negotiatedClient();
  client.input.write(call(1, 'ore_help'));
  expect(await read()).toBe(call(1, 'ore_help').trim());
  first.destroy();
  expect(JSON.parse(await client.read())).toMatchObject({ id: 1, error: expect.any(Object) });
  publishEndpoint(directory, port, 'new-token');
  const next = acceptConnection();
  client.input.write(call(2, 'ore_edit') + call('paid', 'ore_generate'));
  const second = await next;
  const received = reader(second);
  expect(await received()).toBe('new-token');
  second.write('OK\n');
  expect(await received()).toBe(initialize);
  second.write(negotiated.replace('2025-03-26', '2025-11-25') + '\n');
  await expect(received()).rejects.toThrow('Unexpected end of stream');
  for (const id of [2, 'paid']) {
    expect(JSON.parse(await client.read())).toMatchObject({ id, error: { message: expect.stringMatching(/Request not sent/) } });
  }
  client.input.end();
  expect(await client.result).toMatchObject({ code: 0, errors: '' });
});

it('rejects a failed handshake privately, limits retries and accepts a fresh endpoint', async () => {
  const setup = prepareDesktop(directory);
  publishEndpoint(directory, port, 'rejected-token');
  const channel = acceptConnection();
  const client = launch(setup);
  client.input.write(call(1, 'ore_edit'));
  const socket = await channel;
  let received = '';
  socket.on('data', chunk => {
    received += chunk.toString();
    if (received.includes('\n')) socket.end('NO\nprivate log data');
  });
  expect(JSON.parse(await client.read())).toMatchObject({ id: 1, error: { message: expect.stringMatching(/Request not sent/) } });
  client.input.write(call(2, 'ore_generate'));
  expect(JSON.parse(await client.read())).toMatchObject({ id: 2, error: { message: expect.stringMatching(/Request not sent/) } });
  expect(received).toBe('rejected-token\n');
  publishEndpoint(directory, port, 'replacement-token');
  const next = acceptConnection();
  client.input.write(call(3, 'ore_read'));
  const replacement = await next;
  expect(await reader(replacement)()).toBe('replacement-token');
  client.input.end();
  const result = await client.result;
  expect(result).toMatchObject({ code: 0, errors: '' });
  expect(result.output).not.toMatch(/private|token/);
});

it('stays available without an endpoint until the desktop client closes stdin', async () => {
  const client = launch(prepareDesktop(directory));
  client.input.write(initialize + '\n');
  expect(JSON.parse(await client.read())).toMatchObject({ id: 0, error: { message: expect.stringMatching(/Request not sent/) } });
  client.input.end();
  expect(await client.result).toMatchObject({ code: 0, errors: '' });
});
