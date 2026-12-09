// ORE terminal events 1
import { fork, spawn } from 'node:child_process';
import { openSync, writeFileSync, writeSync, closeSync, existsSync, mkdirSync, accessSync, constants } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { finished } from 'node:stream/promises';
import { pruneDevelopmentBuilds } from './build-retention.mjs';
import { markWorking } from './selection.mjs';
import { verifyApplication } from './application-assets.mjs';
import { launcherMessage } from './launcher-messages.mjs';
import { releaseLostControllerLock } from './launcher-lock.mjs';

const application = resolve(process.argv[3] ?? resolve(dirname(fileURLToPath(import.meta.url)), '../..'));
const home = resolve(process.argv[2] ?? '');
const workingTree = process.argv[4] === '--working-tree';
const concise = typeof process.env.ORE_LAUNCH_REPORT === 'string';
const language = process.env.ORE_LAUNCH_LANGUAGE === 'ru' ? 'ru' : 'en';
let report;
let child;
let ready = false;
let stopping = false;
let failed = false;
let failureId = 'startupFailed';
let logBroken = false;
let browser;
const receipt = process.env.ORE_LAUNCH_READY_RECEIPT;
delete process.env.ORE_LAUNCH_READY_RECEIPT;
const readyReceipt = receipt && process.platform === 'win32' &&
  process.env.ORE_PACKAGE_LEASE_HOME === home &&
  dirname(receipt) === resolve(home, 'cache') &&
  /^ready-[a-f0-9-]{36}\.tmp$/u.test(basename(receipt)) ? receipt : null;
// Only the package helper supplies the matching readiness and update files.
if (!readyReceipt || workingTree || process.argv[4] === '--source-installation' ||
    process.env.ORE_LAUNCH_UPDATE_STATUS !== resolve(home, 'cache', `update-${basename(readyReceipt).slice(6, -4)}.status`)) {
  delete process.env.ORE_LAUNCH_UPDATE_STATUS;
}
const startupStarted = performance.now();
// The source and Windows package presenters opt in. Raw child output stays in the report.
const terminalEvents = concise && (process.platform === 'win32'
  ? process.argv[4] === '--terminal-events'
  : process.env.ORE_LAUNCH_EVENTS === '1');
let outputLost = false;
let outputStatus = 0;
let finishedSession = false;
function handleOutputError(error) {
  if (outputLost) return;
  outputLost = true;
  const closed = error.code === 'EPIPE' || error.code === 'ECONNRESET';
  // A TTY presenter may already be gone during an intentional Ctrl+C.
  // An unattended caller losing its reader receives the usual SIGPIPE status.
  if (!closed || !stopping) {
    outputStatus = closed ? 141 : 74;
    process.exitCode ||= outputStatus;
    if (report !== undefined) diagnostic(closed ? 'Launcher output closed; stopping the session.\n' : `Launcher output failed: ${error.message}\n`);
  }
  stop();
}
for (const stream of [process.stdout, process.stderr]) stream.on('error', handleOutputError);
function line(text, stream = process.stdout) {
  if (outputLost) return;
  stream.write(text+'\n', error => { if (error) handleOutputError(error); });
}
function say(id, params = {}) {
  if (terminalEvents) line(id === 'openUrl' ? 'openUrl ' + params.url : id);
  else line(launcherMessage(id, language, params));
}
function diagnostic(value) {
  if (logBroken) return false;
  try { writeSync(report, value); return true; }
  catch {
    logBroken = true; failed = true;
    say('logFailed');
    stop();
    return false;
  }
}
function assistance() {
  if (logBroken || terminalEvents) return;
  say('assistance'); line(logPath);
}
function stop() {
  if (stopping || finishedSession) return;
  stopping = true;
  if (ready) say('stopping');
  if (child?.connected) child.disconnect();
  if (browser?.pid) browser.kill('SIGTERM');
}
function openBrowser(url) {
  const command = process.platform === 'win32' ? resolve(process.env.SystemRoot ?? 'C:\\Windows', 'System32/rundll32.exe') : process.platform === 'darwin' ? 'open' : 'xdg-open';
  browser = spawn(command, process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url], { stdio: 'ignore' });
  let reported = false;
  function browserFailed(cause) {
    if (reported || stopping || finishedSession) return;
    reported = true; diagnostic(`Browser open failed: ${cause}\n`);
    say('browserFailed');
    if (!terminalEvents) say('openUrl', { url: url });
  }
  browser.once('error', error => browserFailed(error.message));
  browser.once('exit', (code, signal) => { if (code !== 0) browserFailed(`exit ${code}, signal ${signal}`); });
}
const parent = process.ppid;
const monitor = setInterval(() => { if (process.ppid !== parent) stop(); }, 500);
monitor.unref();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stop);
if (process.platform !== 'win32') process.on('SIGXFSZ', () => {
  if (logBroken) return;
  logBroken = true; failed = true; say('logFailed'); stop();
});
if (typeof process.send === 'function') process.once('disconnect', stop);
const logPath = concise ? process.env.ORE_LAUNCH_REPORT : resolve(home, 'logs', `startup-${Date.now()}-${process.pid}.log`);
try {
  for (const directory of ['data', 'cache', 'logs', 'languages']) {
    mkdirSync(resolve(home, directory), { recursive: true, mode: 0o700 });
    accessSync(resolve(home, directory), constants.W_OK);
  }
  report = openSync(logPath, concise ? 'a' : 'wx', 0o600);
  writeSync(report, `Application startup ${application}; Node ${process.versions.node}\n`);
} catch {
  say('logFailed'); process.exit(74);
}
let legacyDatabase;
let recordLegacyReady = () => {};
try {
  const info = workingTree ? (await import('../../dist/server/server/installation.js')).buildInfo() : verifyApplication(application);
  if (!concise) line(`Starting ORE (commit ${info.commit})`);
  diagnostic(`Commit ${info.commit}; schema ${info.schema}; runtime ${info.node}\n`);
  // Retained old payloads lack application-start. This explicit compatibility
  // path preserves their recovery guards; new payloads own them at startup.
  if (process.platform === 'win32' && !existsSync(resolve(application, 'scripts/release/application-start.mjs'))) {
    const { resolveDatabase, recordDatabaseReady } = await import('./database-location.mjs');
    const { inspectDatabase } = await import('./check-database.mjs');
    legacyDatabase = resolveDatabase(home, process.env, true, path => inspectDatabase(application, path, info.schema));
    recordLegacyReady = () => recordDatabaseReady(home, legacyDatabase);
  }
  if (logBroken) process.exit(74);
  say('starting');
  // A retained recovery controller uses its complete startup toolkit when the
  // selected application's helper files are incomplete. The target application
  // still owns its server, schema maximum and native SQLite implementation.
  const startupBoundary = resolve(dirname(fileURLToPath(import.meta.url)), 'application-start.mjs');
  // Children run in the selected payload. Keep relative overrides anchored to
  // the caller, outside the build directory that updates may prune.
  const override = process.env.ROLEPLAY_DATABASE;
  const databaseEnvironment = {};
  if (legacyDatabase) {
    databaseEnvironment.ROLEPLAY_DATABASE = legacyDatabase.path;
    databaseEnvironment.ORE_DATABASE_MUST_EXIST = legacyDatabase.mustExist ? '1' : '0';
  } else if (override?.trim()) {
    databaseEnvironment.ROLEPLAY_DATABASE = resolve(override);
  }
  child = fork(legacyDatabase ? resolve(application, 'dist/server/server/main.js') : startupBoundary, legacyDatabase ? [] : [home, application, ...(workingTree ? ['--working-tree'] : [])], {
    execPath: process.execPath, execArgv: [], cwd: application,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...process.env, ORE_PARENT_IPC: '1', ORE_HOME: home, ...databaseEnvironment, TMPDIR: resolve(home, 'cache'), TMP: resolve(home, 'cache'), TEMP: resolve(home, 'cache') },
  });
  child.stdout.on('data', bytes => diagnostic(bytes));
  child.stderr.on('data', bytes => diagnostic(bytes));
  child.once('error', error => { failed = true; diagnostic(`${error.stack}\n`); });
  child.on('message', value => {
    if (stopping || !value || typeof value !== 'object') return;
    if (value.type === 'startup-progress' && typeof value.stage === 'string' && /^[a-z-]{1,80}$/u.test(value.stage)) {
      if (diagnostic(`[Startup +${Math.round(performance.now() - startupStarted)}ms] ${value.stage}\n`)) {
        process.send?.({ type: 'startup-progress', stage: value.stage }, error => { if (error) stop(); });
      }
      return;
    }
    if (value.type === 'startup-error' && ['alreadyRunning', 'portConflict'].includes(value.id)) { failureId = value.id; return; }
    if (ready || value.type !== 'ready' || typeof value.url !== 'string') return;
    // Ready URLs are server-generated loopback/TLS endpoints. Reject control
    // characters instead of allowing a child to inject Terminal instructions.
    let url;
    try {
      url = new URL(value.url);
      if (!['http:', 'https:'].includes(url.protocol) || /[\s\p{Cc}]/u.test(value.url) || url.username || url.password) throw new Error('Invalid ready URL.');
      if (legacyDatabase) {
        recordLegacyReady();
      }
      if (!workingTree) {
        const development = process.argv[4] === '--source-installation';
        const selected = markWorking(home, application, development);
        if (selected && development) {
          try { pruneDevelopmentBuilds(home, selected); }
          catch (error) { diagnostic(`Development build cleanup: ${error.message}\n`); }
        }
      }
      if (!diagnostic(`Ready ${value.url}\n`)) return;
      ready = true;
      process.send?.({ type: 'ready', url: value.url }, error => { if (error) stop(); });
    } catch (error) { failed = true; diagnostic(`${error.stack}\n`); stop(); return; }
    if (terminalEvents) say('openUrl', { url: value.url });
    else {
      say('ready'); say('openUrl', { url: value.url }); line('');
      say('keepWindow'); say('stopHint');
    }
    if (readyReceipt) {
      // The Windows controller allocates a private receipt for this launch.
      // Readiness is reported only after owned IPC and the working selection.
      try { writeFileSync(readyReceipt, '', { flag: 'wx' }); }
      catch (error) { diagnostic(`Could not notify the update checker: ${error.message}\n`); }
    }
    if (process.env.ORE_OPEN_BROWSER === '0') return;
    if (!terminalEvents) say('openingBrowser');
    // Complete the ready output before launching a browser for its reader.
    process.stdout.write('', error => {
      if (error) handleOutputError(error);
      else if (!outputLost && !stopping && !finishedSession) openBrowser(value.url);
    });
  });
  if (stopping && child.connected) child.disconnect();
  const status = await new Promise((accept, reject) => { child.once('error', reject); child.once('exit', (code, signal) => accept(code ?? (signal ? 1 : 0))); });
  // Fork's IPC teardown is independent of stream completion. Drain both pipes
  // explicitly before closing the report, including the final failure bytes.
  await Promise.all([finished(child.stdout, { cleanup: true }), finished(child.stderr, { cleanup: true })]);
  if (logBroken) process.exitCode = 74;
  else if (failed) process.exitCode = 1;
  else process.exitCode = (ready && status) || outputStatus || (ready ? 0 : 1);
  if (stopping && !ready && !failed) say('cancelled');
  else if (!ready || failed || status !== 0) {
    diagnostic(`Startup/server failure; exit ${status}. No older code was launched. Use recover.command --list to see the available recovery builds.\n`);
    if (!logBroken) { say(failureId); assistance(); }
  } else say('stopped');
} catch (error) {
  diagnostic(`${error.stack}\nNo alternative database was selected. Use recover.command --list to see the available recovery builds.\n`);
  if (!logBroken) {
    if (!concise) line(error.message, process.stderr);
    say('startupFailed'); assistance();
  }
  process.exitCode = logBroken ? 74 : 1;
} finally {
  finishedSession = true;
  if (browser?.pid && browser.exitCode === null && browser.signalCode === null) browser.kill('SIGTERM');
  clearInterval(monitor);
  try { releaseLostControllerLock(home, parent, process.env.ORE_LAUNCH_LOCK_TOKEN); }
  catch (error) { diagnostic(`Lock cleanup failed: ${error.stack}\n`); if (!process.exitCode) process.exitCode = 75; }
  if (report !== undefined) { closeSync(report); report = undefined; }
  if (process.connected) process.disconnect();
}
