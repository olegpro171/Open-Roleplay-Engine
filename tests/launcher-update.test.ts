import { randomUUID } from 'node:crypto';
import { mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { expect, it } from 'vitest';
import { launcherUpdateFile, LauncherUpdateObserver } from '../src/server/launcher-update.js';
import type { LauncherUpdate } from '../src/shared/launcher-update.js';

it('accepts only a launch-specific status path in the leased Windows package cache', () => {
  const home = 'C:\\ORE installation\\ORE-internal';
  const launchId = randomUUID();
  const name = `update-${launchId}.status`;
  const path = win32.join(home, 'cache', name);
  const env = { ORE_HOME: home, ORE_PACKAGE_LEASE_HOME: home, ORE_LAUNCH_UPDATE_STATUS: path };
  expect(launcherUpdateFile(env, 'win32')).toEqual({ path, launchId });
  expect(launcherUpdateFile(env, 'linux')).toBeUndefined();
  expect(launcherUpdateFile({ ...env, ORE_PACKAGE_LEASE_HOME: undefined }, 'win32')).toBeUndefined();
  expect(launcherUpdateFile({ ...env, ORE_LAUNCH_UPDATE_STATUS: undefined }, 'win32')).toBeUndefined();
  for (const other of [name, win32.join(home, name), win32.join(home, 'cache', 'update-old.status'), path + ':stream']) {
    expect(launcherUpdateFile({ ...env, ORE_LAUNCH_UPDATE_STATUS: other }, 'win32')).toBeUndefined();
  }
});

it.each(['ready', 'finished'] as const)('observes preparation and caches the terminal %s snapshot across reconnects', async terminal => {
  const directory = mkdtempSync(join(tmpdir(), 'ore-launcher-update-'));
  const launchId = randomUUID();
  const path = join(directory, `update-${launchId}.status`);
  const publish = (phase: string) => {
    writeFileSync(path + '.next', phase);
    renameSync(path + '.next', path);
  };
  const received: LauncherUpdate[] = [];
  const observer = new LauncherUpdateObserver({ path, launchId });
  const subscribe = () => observer.subscribe(update => received.push(update));
  const latest = () => received.at(-1);
  if (terminal === 'ready') publish('ready' + 'x'.repeat(1_000));
  let unsubscribe = subscribe();
  try {
    await expect.poll(latest).toEqual({ launchId, phase: null });
    publish('preparing');
    await expect.poll(latest, { timeout: 5000 }).toEqual({ launchId, phase: 'preparing' });
    // Before a terminal snapshot, losing the file (for example during failed
    // preparation) must clear the notice and allow a later successful read.
    if (terminal === 'ready') {
      unlinkSync(path);
      await expect.poll(latest, { timeout: 5000 }).toEqual({ launchId, phase: null });
    }
    publish(terminal);
    const expected = { launchId, phase: terminal === 'ready' ? 'ready' : null };
    await expect.poll(latest, { timeout: 5000 }).toEqual(expected);
    unsubscribe?.();
    received.length = 0;
    publish('preparing');
    unsubscribe = subscribe();
    await expect.poll(latest).toEqual(expected);
  } finally {
    unsubscribe?.();
    rmSync(directory, { recursive: true, force: true });
  }
});
