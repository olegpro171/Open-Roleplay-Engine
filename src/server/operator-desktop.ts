import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import type { OperatorStatus } from '../shared/operator.js';

function publish(file: string, contents: string) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, contents, { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function publishJson(file: string, value: unknown) {
  publish(file, JSON.stringify(value, null, 2) + '\n');
}

export function publishEndpoint(directory: string, port: number, token: string) {
  publishJson(join(directory, 'endpoint.json'), { port, token });
}

export function removeEndpoint(directory: string) {
  rmSync(join(directory, 'endpoint.json'), { force: true });
}

function runtimeCommand(directory: string) {
  // Desktop caches the command at install time. The Windows launcher retires
  // older runtimes, so keep a stable junction to the current private Node.
  const runtime = dirname(process.execPath);
  if (process.platform !== 'win32' || basename(runtime) !== `node-v${process.versions.node}-win32-x64`
      || basename(dirname(runtime)) !== 'runtime') return process.execPath;
  const link = join(directory, 'runtime');
  const current = lstatSync(link, { throwIfNoEntry: false });
  if (current && !current.isSymbolicLink()) return process.execPath;
  if (!current || readlinkSync(link) !== runtime) {
    if (current) unlinkSync(link);
    try { symlinkSync(runtime, link, 'junction'); }
    catch { return process.execPath; } // Some removable filesystems cannot store junctions.
  }
  return join(link, 'node.exe');
}

export function prepareDesktop(directory: string): NonNullable<OperatorStatus['setup']> {
  const root = resolve(directory);
  const bridge = join(root, 'ore.mjs');
  const development = import.meta.url.endsWith('.ts');
  const source = readFileSync(new URL(development ? './operator-bridge.ts' : './operator-bridge.js', import.meta.url), 'utf8');
  publish(bridge, development ? stripTypeScriptTypes(source) : source);
  const command = runtimeCommand(root);
  const args = [bridge];

  // The installed plugin is a copy. Keep both the renewable endpoint and the
  // bridge outside the marketplace so no credential is copied to the client.
  const desktop = join(root, 'desktop');
  const marketplace = join(desktop, '.agents', 'plugins', 'marketplace.json');
  const plugin = join(desktop, 'plugins', 'ore');
  const manifest = join(plugin, '.codex-plugin', 'plugin.json');
  for (const path of [dirname(marketplace), dirname(manifest)]) mkdirSync(path, { recursive: true, mode: 0o700 });
  const identity = createHash('sha256').update(root).digest('hex').slice(0, 12);
  // The native desktop manifest allows an absolute executable path. This
  // launches ORE's own Node directly, without a shell or a global Node install.
  publishJson(manifest, {
    name: 'ore', version: '1.0.0', description: 'Work with stories and libraries in this local Open Roleplay Engine installation.',
    requires_local_executor: true, interface: { displayName: 'ORE' }, mcpServers: './.mcp.json',
  });
  publishJson(join(plugin, '.mcp.json'), { mcpServers: { ore: { command, args } } });
  publishJson(marketplace, {
    name: `ore-local-${identity}`, interface: { displayName: 'ORE' },
    plugins: [{
      name: 'ore', source: { source: 'local', path: './plugins/ore' }, category: 'Productivity',
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
    }],
  });
  return { url: `codex://plugins/ore?marketplacePath=${encodeURIComponent(marketplace)}`, marketplace, command, args };
}
