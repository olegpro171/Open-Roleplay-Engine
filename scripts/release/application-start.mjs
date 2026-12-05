// Application startup owns database resolution/compatibility and ready recording.
// The external updater and foreground controller never open saved SQLite data.
import { fork, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDatabase, recordDatabaseReady } from './database-location.mjs';
import { inspectDatabase } from './check-database.mjs';

const [home, application, mode] = process.argv.slice(2);
let child;
let stopping = !process.connected;
function stop() { stopping = true; if (child?.connected) child.disconnect(); }
function send(value) {
  if (!process.connected) { stop(); return; }
  process.send?.(value, error => { if (error) stop(); });
}
function checkLegacyUpgradePort() {
  const host = process.env.ROLEPLAY_HOST ?? '127.0.0.1', port = process.env.ROLEPLAY_PORT ?? '3000';
  if (!['localhost', '127.0.0.1', '::1'].includes(host) && !(process.env.ROLEPLAY_TLS_CERT && process.env.ROLEPLAY_TLS_KEY)) {
    throw new Error('Legacy non-loopback startup requires ROLEPLAY_TLS_CERT and ROLEPLAY_TLS_KEY.');
  }
  const probe = fileURLToPath(new URL('./startup-smoke.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [probe, '--probe-listener', host, port], { env: {}, encoding: 'utf8', timeout: 5000 });
  if (result.status === 75) {
    send({ type: 'startup-error', id: 'portConflict' });
    throw new Error(`Port ${port} is occupied. Stop the other ORE terminal or choose ROLEPLAY_PORT.`);
  }
  if (result.status !== 0) throw new Error(result.error?.message || result.stderr || 'Could not verify the configured listener before a database upgrade.');
}
process.once('disconnect', stop);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, stop);
try {
  send({ type: 'startup-progress', stage: 'resolving-database' });
  const establishedEnvironment = { ...process.env };
  delete establishedEnvironment.ORE_LAUNCH_REPORT;
  delete establishedEnvironment.ORE_LAUNCH_EVENTS;
  delete establishedEnvironment.ORE_LAUNCH_LOCK_TOKEN;
  delete establishedEnvironment.ORE_WINDOWS_BUILD_EVENTS;
  const info = mode === '--working-tree' ? (await import('../../dist/server/server/installation.js')).buildInfo() : JSON.parse(readFileSync(resolve(application, 'build-info.json'), 'utf8'));
  send({ type: 'startup-progress', stage: 'checking-database' });
  const legacyBinding = process.platform !== 'win32' && (mode === '--working-tree'
    ? (await import('../../dist/server/shared/build-info.js')).bindsBeforeDatabase !== true
    : JSON.parse(readFileSync(resolve(application, 'manifest.json'), 'utf8')).bindsBeforeDatabase !== true);
  const database = resolveDatabase(home, process.env, true, path => {
    const schema = inspectDatabase(application, path, info.schema, legacyBinding);
    if (legacyBinding && schema < info.schema) {
      checkLegacyUpgradePort();
      inspectDatabase(application, path, info.schema, true);
    }
  });
  if (!stopping) {
    send({ type: 'startup-progress', stage: 'loading-server' });
    child = fork(resolve(application, 'dist/server/server/main.js'), [], {
      execPath: process.execPath, execArgv: [], cwd: application,
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      env: { ...establishedEnvironment, ORE_PARENT_IPC: '1', ORE_HOME: home, ROLEPLAY_DATABASE: database.path, ORE_DATABASE_MUST_EXIST: database.mustExist ? '1' : '0' },
    });
    child.on('message', value => {
      if (stopping || !value || typeof value !== 'object') return;
      if (value.type === 'startup-progress') { send(value); return; }
      if (value.type === 'startup-error') { send(value); return; }
      if (value.type !== 'ready' || typeof value.url !== 'string') return;
      try { recordDatabaseReady(home, database); send(value); }
      catch (error) { console.error(error.stack); process.exitCode = 1; stop(); }
    });
    child.once('error', error => { console.error(error.stack); process.exitCode = 1; if (process.connected) process.disconnect(); });
    child.once('exit', (code, signal) => { process.exitCode ||= code ?? (signal ? 1 : 0); if (process.connected) process.disconnect(); });
  }
} catch (error) {
  if (error.code === 'ORE_DATABASE_OWNED') send({ type: 'startup-error', id: 'alreadyRunning' });
  console.error(`${error.stack}\nNo alternative database was selected. Use recover.command --list to see the available recovery builds.`);
  process.exitCode = 1;
  if (process.connected) process.disconnect();
}
