// The platform entry owns the checkout build/session lock and imports its .env.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major !== 24 && !(major === 22 && minor >= 14)) {
  console.error(`ORE development requires Node 22.14+ (22.x) or 24.x. Found ${process.version}.`);
  process.exit(1);
}
const source = resolve(dirname(fileURLToPath(import.meta.url)), '..');
function npm(args) {
  // Windows npm.cmd needs cmd.exe. Only fixed script-owned arguments enter it.
  const result = process.platform === 'win32'
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'npm.cmd', ...args], { cwd: source, stdio: 'inherit' })
    : spawnSync('npm', args, { cwd: source, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const key = createHash('sha256').update([process.versions.node, process.platform, process.arch].join('/'));
for (const name of ['package.json', 'package-lock.json']) key.update(readFileSync(join(source, name)));
const fingerprint = key.digest('hex');
const receipt = join(source, 'node_modules/.ore-development-install');
if (!existsSync(receipt) || readFileSync(receipt, 'utf8') !== fingerprint) {
  npm(['ci', '--include=dev', '--include=optional', '--ignore-scripts', '--no-audit', '--no-fund']);
  mkdirSync(dirname(receipt), { recursive: true });
  writeFileSync(receipt, fingerprint);
}
npm(['run', 'build']);
