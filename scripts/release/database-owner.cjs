const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

function windowsStartTicks(pid) {
  const shell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command',
    `[Diagnostics.Process]::GetProcessById(${pid}).StartTime.ToUniversalTime().Ticks`],
  { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  const text = result.stdout?.trim();
  return result.status === 0 && /^\d{17,19}$/u.test(text) ? text : null;
}

function readProcessStart(pid) {
  if (process.platform === 'win32') return windowsStartTicks(pid);
  let identity;
  if (process.platform === 'linux') {
    try {
      const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      // comm (field 2) is parenthesized and may contain spaces or parentheses.
      const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      if (!/^[\da-f-]{36}$/u.test(boot) || !/^\d+$/u.test(ticks)) return null;
      identity = `${boot}:${ticks}`;
    } catch { return null; }
  } else if (process.platform === 'darwin') {
    // lstart has one-second resolution. An indistinguishable PID stays live.
    const result = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], {
      env: { LC_ALL: 'C', TZ: 'UTC0' }, encoding: 'utf8', timeout: 2000,
    });
    const start = result.stdout?.trim();
    if (result.status !== 0 || !/^[A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d\d:\d\d:\d\d \d{4}$/u.test(start)) return null;
    identity = start;
  } else return null;
  return createHash('sha256').update(identity).digest('hex');
}

let ownStart;
function processStart(pid) {
  if (pid !== process.pid) return readProcessStart(pid);
  if (ownStart === undefined) ownStart = readProcessStart(pid);
  return ownStart;
}

function createOwnerToken(persistent) {
  const id = randomUUID();
  const start = persistent && processStart(process.pid);
  return start ? `${process.platform}:${start}:${id}` : id;
}

function ownerIsAlive(row) {
  const pid = row.process_id;
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) throw new Error('Invalid database ownership record.');
  try { process.kill(pid, 0); }
  catch (error) {
    if (error.code === 'ESRCH') return false;
    throw new Error('Cannot verify database ownership. Stop all ORE processes before recovery.');
  }
  // Legacy/foreign tokens and inaccessible process details cannot prove PID reuse.
  const recorded = /^(win32|darwin|linux):([\da-f]+):[\da-f-]{36}$/u.exec(row.token);
  if (!recorded || recorded[1] !== process.platform) return true;
  if (!(process.platform === 'win32' ? /^\d{17,19}$/u : /^[\da-f]{64}$/u).test(recorded[2])) return true;
  const current = processStart(pid);
  return current === null || current === recorded[2];
}

module.exports = { createOwnerToken, ownerIsAlive };
