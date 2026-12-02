const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { join } = require('node:path');

let ownStart;
function windowsStartTicks(pid) {
  if (pid === process.pid && ownStart !== undefined) return ownStart;
  const shell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command',
    `[Diagnostics.Process]::GetProcessById(${pid}).StartTime.ToUniversalTime().Ticks`],
  { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  const text = result.stdout?.trim();
  const ticks = result.status === 0 && /^\d{17,19}$/u.test(text) ? text : null;
  if (pid === process.pid) ownStart = ticks;
  return ticks;
}

function createOwnerToken(persistent) {
  const id = randomUUID();
  const start = persistent && process.platform === 'win32' && windowsStartTicks(process.pid);
  return start ? `win32:${start}:${id}` : id;
}

function ownerIsAlive(row) {
  const pid = row.process_id;
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) throw new Error('Invalid database ownership record.');
  try { process.kill(pid, 0); }
  catch (error) {
    if (error.code === 'ESRCH') return false;
    throw new Error('Cannot verify database ownership. Stop all ORE processes before recovery.');
  }
  // An old token or an inaccessible process provides no evidence of PID reuse.
  const recorded = /^win32:(\d{17,19}):[\da-f-]{36}$/u.exec(row.token);
  if (process.platform !== 'win32' || !recorded) return true;
  const current = windowsStartTicks(pid);
  return current === null || current === recorded[1];
}

module.exports = { createOwnerToken, ownerIsAlive };
