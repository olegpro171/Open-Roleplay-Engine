import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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
  return { input: child.stdin, result };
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
  client.input.end(request);
  const socket = await channel;
  let received = '';
  for await (const chunk of socket) {
    received += chunk.toString();
    if (received === token + '\n') {
      socket.write('O');
      socket.write('K\n' + notice);
    } else if (received.endsWith(request)) {
      socket.write(reply);
    }
  }
  expect(received).toBe(token + '\n' + request);
  expect(await client.result).toEqual({ code: 0, output: notice + reply, errors: '' });
});

it('keeps cached launch paths usable after a restart and exits when ORE closes or is disabled', async () => {
  const setup = prepareDesktop(directory);
  publishEndpoint(directory, port, 'old-token');
  expect(prepareDesktop(directory)).toEqual(setup);
  publishEndpoint(directory, port, 'new-token');
  const channel = acceptConnection();
  const client = launch(setup);
  const socket = await channel;
  let received = '';
  socket.on('data', chunk => {
    received += chunk.toString();
    if (received.includes('\n')) socket.end('OK\n');
  });
  expect(await client.result).toEqual({ code: 0, output: '', errors: '' });
  expect(received).toBe('new-token\n');
  removeEndpoint(directory);
  expect(await launch(setup).result).toEqual({ code: 1, output: '', errors: '' });
});

it('does not forward client input or emit server text after a rejected handshake', async () => {
  const setup = prepareDesktop(directory);
  publishEndpoint(directory, port, 'rejected-token');
  const channel = acceptConnection();
  const client = launch(setup);
  client.input.write('private story data\n');
  const socket = await channel;
  let received = '';
  socket.on('data', chunk => {
    received += chunk.toString();
    if (received.includes('\n')) socket.end('NO\nprivate log data');
  });
  expect(await client.result).toEqual({ code: 1, output: '', errors: '' });
  expect(received).toBe('rejected-token\n');
});
