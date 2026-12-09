import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { win32 } from 'node:path';
import type { LauncherUpdate } from '../shared/launcher-update.js';

export interface LauncherUpdateFile {
  path: string;
  launchId: string;
}

export function launcherUpdateFile(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): LauncherUpdateFile | undefined {
  const home = env.ORE_HOME;
  const path = env.ORE_LAUNCH_UPDATE_STATUS;
  if (platform !== 'win32' || !home || !win32.isAbsolute(home) || env.ORE_PACKAGE_LEASE_HOME !== home || !path) return;
  const name = win32.basename(path);
  const match = /^update-([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.status$/u.exec(name);
  if (!match || path !== win32.join(home, 'cache', name)) return;
  return { path, launchId: match[1] };
}

async function readPhase(path: string): Promise<LauncherUpdate['phase'] | 'finished'> {
  try {
    if (!(await lstat(path)).isFile()) return null;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      // Read one byte past the longest allowed phase so a malformed file stays bounded.
      const bytes = Buffer.alloc(10);
      const { bytesRead } = await file.read(bytes);
      const value = bytes.toString('utf8', 0, bytesRead);
      return value === 'preparing' || value === 'ready' || value === 'finished' ? value : null;
    } finally { await file.close(); }
  } catch { return null; }
}

type Subscriber = (update: LauncherUpdate) => void;

export class LauncherUpdateObserver {
  private readonly subscribers = new Map<Subscriber, LauncherUpdate['phase'] | undefined>();
  private terminal?: LauncherUpdate;
  private reading = false;
  private timer?: NodeJS.Timeout;

  constructor(private readonly file: LauncherUpdateFile) {}

  subscribe(notify: Subscriber) {
    if (this.terminal) {
      notify(this.terminal);
      return;
    }
    this.subscribers.set(notify, undefined);
    clearTimeout(this.timer);
    void this.refresh();
    return () => {
      this.subscribers.delete(notify);
      if (!this.subscribers.size) clearTimeout(this.timer);
    };
  }

  private async refresh() {
    // All tabs share one read at a time. A late subscriber receives the current
    // snapshot even when the update completed before the browser opened.
    if (this.reading) return;
    this.reading = true;
    try {
      const state = await readPhase(this.file.path);
      const phase = state === 'finished' ? null : state;
      const update = { launchId: this.file.launchId, phase };
      // The launcher runs exactly one background check in this process lifetime.
      if (state === 'finished' || state === 'ready') this.terminal = update;
      for (const [notify, lastPhase] of this.subscribers) {
        if (phase === lastPhase) continue;
        this.subscribers.set(notify, phase);
        notify(update);
      }
      if (this.terminal) this.subscribers.clear();
    } finally {
      this.reading = false;
      if (this.subscribers.size) this.timer = setTimeout(() => { void this.refresh(); }, 1000).unref();
    }
  }
}
