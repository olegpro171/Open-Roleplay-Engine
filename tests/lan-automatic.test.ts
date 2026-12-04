import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError } from '../src/core/errors.js';
import { message } from '../src/shared/localization.js';
import { LanAccess } from '../src/server/lan.js';
import { normalizeLocalHostname } from '../src/server/lan-hostname.js';
import * as publication from '../src/server/lan-publication.js';
import type { PublishLanHostname } from '../src/server/lan-publication.js';
import type { LanRoute, ListenLan } from '../src/server/lan-listener.js';
import type { LanInterface } from '../src/shared/lan.js';

const wifi: LanInterface = { id: 'en0:192.168.1.5', name: 'en0', address: '192.168.1.5', netmask: '255.255.255.0', prefix: 24 };
const ethernet: LanInterface = { id: 'en1:10.0.0.5', name: 'en1', address: '10.0.0.5', netmask: '255.255.255.0', prefix: 24 };
type Opened = { binding: LanInterface; port: number; route: LanRoute; failed: () => void; closed: boolean };
let directory: string;
let file: string;
let available: LanInterface[];
let opened: Opened[];
let bindError: Error | null;
let lan: LanAccess;
let bindGate: (() => Promise<void>) | null;
let hostname: () => Promise<string>;
const listen: ListenLan = async (binding, port, route, failed) => {
  if (bindGate) await bindGate();
  if (bindError) throw bindError;
  const listener = { binding: { ...binding }, port, route, failed, closed: false };
  opened.push(listener);
  return { close: async () => { listener.closed = true; } };
};
function controller(publishHostname: PublishLanHostname | null = null) {
  return new LanAccess(file, () => {}, { interfaces: () => available, hostname: () => hostname(), listen, publishHostname });
}
async function enable() {
  return lan.save({ revision: lan.status(true).revision, enabled: true, automatic: true, interfaceId: 'ignored-manual-choice', port: 4567 });
}
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  directory = mkdtempSync(join(tmpdir(), 'ore-lan-auto-'));
  file = join(directory, 'lan.json');
  hostname = async () => 'ore-fixture.local';
  available = [{ ...wifi }]; opened = []; bindError = null; bindGate = null;
  lan = controller();
  await lan.start();
});
afterEach(async () => {
  await lan.close();
  vi.useRealTimers();
  rmSync(directory, { recursive: true, force: true });
});

it('defaults to automatic selection, uses port 3000, and recovers IP/subnet/interface changes without browser commands', async () => {
  expect(lan.status(true).settings).toEqual({ enabled: false, automatic: true, interfaceId: null, port: 3000 });
  expect(opened).toHaveLength(0);
  expect((await enable()).runtime).toEqual({ state: 'listening', subnet: '192.168.1.0/24', url: 'http://ore-fixture.local:3000', ipv4Url: 'http://192.168.1.5:3000', hostname: { state: 'available', url: 'http://ore-fixture.local:3000' } });
  const saved = readFileSync(file, 'utf8');
  expect(lan.status(true).settings).toEqual({ enabled: true, automatic: true, interfaceId: null, port: 3000 });
  expect(opened[0].port).toBe(3000);
  available = [{ ...ethernet }, { ...wifi }];
  await vi.advanceTimersByTimeAsync(3000);
  expect(opened).toHaveLength(1);
  expect(lan.status(true).runtime).toMatchObject({ ipv4Url: 'http://192.168.1.5:3000' });
  available = [{ ...ethernet }, { ...wifi, id: 'en0:192.168.2.9', address: '192.168.2.9' }];
  await vi.advanceTimersByTimeAsync(3000);
  expect(opened[0].closed).toBe(true);
  expect(opened[1].binding.address).toBe('192.168.2.9');
  expect(lan.status(true).runtime).toMatchObject({ ipv4Url: 'http://192.168.2.9:3000', subnet: '192.168.2.0/24' });
  available = [{ ...ethernet }];
  await vi.advanceTimersByTimeAsync(3000);
  expect(opened[1].closed).toBe(true);
  expect(opened[2].binding).toEqual(ethernet);
  available = [{ ...ethernet, netmask: '255.255.0.0', prefix: 16 }];
  await vi.advanceTimersByTimeAsync(3000);
  expect(opened[2].closed).toBe(true);
  expect(opened[3].binding.prefix).toBe(16);
  expect(lan.status(true).runtime).toEqual({ state: 'listening', subnet: '10.0.0.0/16', url: 'http://ore-fixture.local:3000', ipv4Url: 'http://10.0.0.5:3000', hostname: { state: 'available', url: 'http://ore-fixture.local:3000' } });
  expect(lan.status(true).revision).toBe(1);
  expect(readFileSync(file, 'utf8')).toBe(saved);
});

it('chooses the platform publisher independently of computer hostname discovery', async () => {
  await lan.close();
  const publish = vi.spyOn(publication, 'publishWindowsLanHostname').mockImplementation((_binding, _port, label, update) => {
    update(`${label}.local`);
    return { close: async () => {} };
  });
  try {
    lan = new LanAccess(file, () => {}, { interfaces: () => available, hostname: async () => 'synthetic-computer', listen });
    await lan.start();
    const result = await enable();
    if (process.platform === 'win32') {
      expect(publish).toHaveBeenCalledOnce();
      expect(result.runtime).toMatchObject({ url: expect.stringMatching(/^http:\/\/ore-[0-9a-f]{12}\.local:3000$/) });
    } else {
      expect(publish).not.toHaveBeenCalled();
      expect(result.runtime).toMatchObject({ url: 'http://synthetic-computer.local:3000' });
    }
  } finally { publish.mockRestore(); }
});

it('keeps checking through offline startup, occupied ports, listener failure and reconnect, then stops on disable', async () => {
  available = [];
  expect((await enable()).runtime.state).toBe('unavailable');
  expect(lan.status(true).runtime).not.toHaveProperty('ipv4Url');
  expect(lan.status(true).runtime).not.toHaveProperty('subnet');
  await lan.close();
  lan = controller();
  await lan.start();
  expect(vi.getTimerCount()).toBe(1);
  available = [{ ...wifi }];
  bindError = Object.assign(new Error('Occupied fixture port'), { code: 'EADDRINUSE' });
  await vi.advanceTimersByTimeAsync(3000);
  const busy = lan.status(true).runtime;
  expect(busy.state).toBe('unavailable');
  if (busy.state !== 'unavailable') throw new Error('Expected occupied port status.');
  expect(busy.message).toContain('retry automatically');
  bindError = null;
  await vi.advanceTimersByTimeAsync(3000);
  expect(lan.status(true).runtime.state).toBe('listening');
  opened[0].failed();
  expect(opened[0].closed).toBe(true);
  await vi.advanceTimersByTimeAsync(3000);
  expect(opened).toHaveLength(2);
  available = [];
  await vi.advanceTimersByTimeAsync(3000);
  expect(opened[1].closed).toBe(true);
  available = [{ ...ethernet }];
  await vi.advanceTimersByTimeAsync(3000);
  expect(opened[2].binding).toEqual(ethernet);
  await lan.save({ revision: 1, enabled: false, automatic: true, interfaceId: null, port: 3000 });
  expect(opened[2].closed).toBe(true);
  expect(lan.status(true).runtime).toEqual({ state: 'off' });
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(9000);
  expect(opened).toHaveLength(3);
});

it('serializes disable after an in-flight rebind and rejects stale settings without reviving a listener', async () => {
  available = [];
  await enable();
  available = [{ ...wifi }];
  let entered: () => void = () => {};
  const binding = new Promise<void>(resolve => { entered = resolve; });
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  bindGate = async () => { entered(); await gate; };
  const recovery = lan.refresh();
  await binding;
  const stop = lan.save({ revision: 1, enabled: false, automatic: true, interfaceId: null, port: 3000 });
  release();
  await recovery;
  expect((await stop).runtime.state).toBe('off');
  expect(opened).toHaveLength(1);
  expect(opened[0].closed).toBe(true);
  await expect(lan.save({ revision: 1, enabled: true, automatic: true, interfaceId: null, port: 3000 })).rejects.toThrow('changed');
  expect(vi.getTimerCount()).toBe(0);
});

it('discards a late bind result after shutdown and cleans its timers and transport', async () => {
  available = [];
  await enable();
  available = [{ ...wifi }];
  let entered: () => void = () => {};
  const binding = new Promise<void>(resolve => { entered = resolve; });
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  bindGate = async () => { entered(); await gate; };
  const recovery = lan.refresh();
  await binding;
  const stopping = lan.close();
  release();
  await Promise.all([recovery, stopping]);
  expect(opened[0].closed).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([true, false])('upgrades version-1 settings to automatic mode while preserving enabled=%s and the saved revision', async enabled => {
  await lan.close();
  writeFileSync(file, JSON.stringify({ version: 1, revision: 7, settings: { enabled, interfaceId: wifi.id, port: 4567 }, binding: wifi }));
  lan = controller();
  await lan.start();
  expect(lan.status(true).revision).toBe(7);
  expect(lan.status(true).settings).toEqual({ enabled, automatic: true, interfaceId: null, port: 3000 });
  expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe(2);
  expect(opened).toHaveLength(enabled ? 1 : 0);
  if (enabled) expect(opened[0].port).toBe(3000);
  await lan.close();
  lan = controller();
  await lan.start();
  expect(lan.status(true).settings.automatic).toBe(true);
});

it('keeps manual mode explicit and preserves it across a version-2 restart', async () => {
  await lan.save({ revision: 0, enabled: true, automatic: false, interfaceId: wifi.id, port: 4567 });
  expect(opened[0].port).toBe(4567);
  await lan.close();
  lan = controller();
  await lan.start();
  expect(lan.status(true).settings.automatic).toBe(false);
  expect(opened[1].port).toBe(4567);
  available = [{ ...ethernet }];
  await vi.advanceTimersByTimeAsync(3000);
  expect(lan.status(true).runtime).toMatchObject({ state: 'unavailable' });
  expect(lan.status(true).runtime).not.toHaveProperty('ipv4Url');
  expect(opened).toHaveLength(2);
});

it('normalizes only valid local hostnames for the exact host allowlist', () => {
  expect(normalizeLocalHostname('MacBook-Pro-Oleg\n')).toBe('macbook-pro-oleg.local');
  expect(normalizeLocalHostname('ORE.local.')).toBe('ore.local');
  for (const value of ['ore.local.attacker.example', 'localhost:3000', '-bad', 'ore/name', '', 'a'.repeat(64)]) expect(normalizeLocalHostname(value)).toBeNull();
});

it.each(['discovery', 'invalid'])('starts IPv4 independently of %s hostname failure and preserves it across restart', async failure => {
  hostname = failure === 'discovery'
    ? async () => { throw new AppError(503, 'lan_hostname_unavailable', message('errors.the_computer_s_local_hostname_could_not_be')); }
    : async () => 'ore.local.attacker.example';
  const expected = {
    state: 'listening', url: 'http://192.168.1.5:3000', ipv4Url: 'http://192.168.1.5:3000',
    hostname: { state: 'unavailable', localized: { key: failure === 'discovery' ? 'errors.the_computer_s_local_hostname_could_not_be' : 'errors.the_computer_needs_a_valid_local_hostname_before' } },
  };
  expect((await enable()).runtime).toMatchObject(expected);
  expect(opened).toHaveLength(1);
  const saved = readFileSync(file, 'utf8');
  await lan.close();
  lan = controller();
  await lan.start();
  expect(lan.status(true).runtime).toMatchObject(expected);
  expect(lan.status(true).revision).toBe(1);
  expect(readFileSync(file, 'utf8')).toBe(saved);
});

it('keeps unexpected hostname errors visible as transport failure', async () => {
  hostname = async () => { throw new Error('Unexpected fixture defect'); };
  expect((await enable()).runtime.state).toBe('unavailable');
  expect(lan.status(true).runtime).not.toHaveProperty('ipv4Url');
  expect(opened).toHaveLength(0);
});

it('advertises the preferred adapter rather than the first available adapter after an address change', async () => {
  available = [{ ...ethernet }];
  await enable();
  available = [{ ...wifi }, { ...ethernet, id: 'en1:10.0.0.9', address: '10.0.0.9' }];
  expect(lan.status(true).runtime.state).toBe('unavailable');
  expect(lan.status(true).runtime).not.toHaveProperty('ipv4Url');
  await lan.refresh();
  expect(opened[1].binding.address).toBe('10.0.0.9');
  expect(lan.status(true).runtime).toMatchObject({ ipv4Url: 'http://10.0.0.9:3000', hostname: { state: 'available', url: 'http://ore-fixture.local:3000' } });
  expect(lan.status(true).revision).toBe(1);
});

function probe(listener: Opened, host: string) {
  const socket = new Socket();
  Object.defineProperties(socket, { localAddress: { value: listener.binding.address }, remoteAddress: { value: '192.168.1.20' } });
  const request = new IncomingMessage(socket);
  request.headers.host = host;
  const response = new ServerResponse(request);
  listener.route(request, response);
  return lan.isLanRequest(request);
}

it('refreshes recovered, renamed and lost hostnames without replacing a healthy IPv4 listener', async () => {
  hostname = async () => '';
  await enable();
  const saved = readFileSync(file, 'utf8');
  for (const [discovered, expected] of [['first', 'first.local'], ['renamed', 'renamed.local'], ['', null]] as const) {
    hostname = async () => discovered;
    await vi.advanceTimersByTimeAsync(60_000);
    const status = lan.status(true);
    expect(status.runtime).toMatchObject({
      state: 'listening', hostname: expected ? { state: 'available', url: `http://${expected}:3000` } : { state: 'unavailable' },
    });
    for (const name of ['first.local', 'renamed.local']) expect(probe(opened[0], `${name}:3000`)).toBe(name === expected);
    expect(probe(opened[0], '192.168.1.5:3000')).toBe(true);
  }
  expect(opened).toHaveLength(1);
  expect(readFileSync(file, 'utf8')).toBe(saved);
});

it('admits only a committed publication, withdraws it on loss and ignores callbacks from retired attempts', async () => {
  await lan.close();
  const attempts: { name: string; update: (name: string | null) => void; close: () => Promise<void> }[] = [];
  const publisher: PublishLanHostname = (binding, port, label, update) => {
    expect(label).toMatch(/^ore-[0-9a-f]{12}$/);
    expect(binding.address).toBe(available[0].address);
    expect(port).toBe(3000);
    const handle = { name: `${label}.local`, update, close: vi.fn(async () => {}) };
    attempts.push(handle);
    return handle;
  };
  lan = controller(publisher);
  await lan.start();
  expect(attempts).toHaveLength(0);
  expect((await enable()).runtime).toMatchObject({ state: 'listening', hostname: { state: 'unavailable', localized: { key: 'lan_settings.hostname_publishing' } } });
  const saved = readFileSync(file, 'utf8');
  const name = attempts[0].name;
  const host = `${name}:3000`;
  expect(probe(opened[0], 'ore-fixture.local:3000')).toBe(true);
  expect(probe(opened[0], host)).toBe(false);
  attempts[0].update(name);
  expect(lan.status(true).runtime).toMatchObject({ url: `http://${host}`, hostname: { state: 'available' } });
  expect(probe(opened[0], host)).toBe(true);
  expect(probe(opened[0], `${name}:3001`)).toBe(false);
  attempts[0].update(null);
  attempts[0].update(name);
  expect(lan.status(true).runtime).toMatchObject({ state: 'listening', url: 'http://192.168.1.5:3000', hostname: { localized: { key: 'lan_settings.hostname_publish_failed' } } });
  expect(probe(opened[0], host)).toBe(false);
  expect(probe(opened[0], '192.168.1.5:3000')).toBe(true);
  await vi.advanceTimersByTimeAsync(3000);
  expect(attempts).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(attempts).toHaveLength(2);
  expect(attempts[0].close).toHaveBeenCalledOnce();
  attempts[0].update(name);
  expect(probe(opened[0], host)).toBe(false);
  attempts[1].update(name);
  expect(probe(opened[0], host)).toBe(true);
  available = [{ ...wifi, id: 'en0:192.168.1.8', address: '192.168.1.8' }];
  await lan.refresh();
  expect(attempts[1].close).toHaveBeenCalledOnce();
  expect(attempts).toHaveLength(3);
  attempts[1].update(name);
  expect(probe(opened[1], host)).toBe(false);
  attempts[2].update(name);
  expect(probe(opened[1], host)).toBe(true);
  expect(readFileSync(file, 'utf8')).toBe(saved);
  await lan.save({ revision: 1, enabled: false, automatic: true, interfaceId: null, port: 3000 });
  expect(attempts[2].close).toHaveBeenCalledOnce();
  attempts[2].update(name);
  expect(lan.status(true).runtime).toEqual({ state: 'off' });
  expect(probe(opened[1], host)).toBe(false);
});

it.each([null, 'unrelated.local', 'ore-name.local.other.example'])('withdraws a publisher that reports %s before returning its handle', async invalidName => {
  await lan.close();
  const close = vi.fn(async () => {});
  const publish: PublishLanHostname = (_binding, _port, label, update) => {
    update(invalidName);
    update(`${label}.local`); // A later success from the failed attempt has no authority.
    return { close };
  };
  lan = controller(publish);
  await lan.start();
  expect((await enable()).runtime).toMatchObject({ state: 'listening', hostname: { localized: { key: 'lan_settings.hostname_publish_failed' } } });
  expect(close).toHaveBeenCalledOnce();
  if (invalidName) expect(probe(opened[0], `${invalidName}:3000`)).toBe(false);
  await lan.close();
  expect(close).toHaveBeenCalledOnce();
});

it('keeps the bookmark through restarts, PC rename and wake on the same address', async () => {
  await lan.close();
  const names: string[] = [];
  const close = vi.fn(async () => {});
  const publish: PublishLanHostname = (_binding, _port, label, update) => {
    names.push(label);
    update(`${label}.local`);
    return { close };
  };
  hostname = async () => '';
  lan = controller(publish);
  await lan.start();
  await enable();
  expect(names).toHaveLength(1);
  const host = `${names[0]}.local:3000`;
  const saved = readFileSync(file, 'utf8');
  const identity = readFileSync(`${file}.bookmark`, 'utf8');
  expect(JSON.parse(identity)).toEqual({ version: 1, id: names[0].slice(4) });
  expect(probe(opened[0], host)).toBe(true);
  hostname = async () => 'renamed-pc';
  await vi.advanceTimersByTimeAsync(60_000);
  expect(names).toHaveLength(1);
  expect(probe(opened[0], 'renamed-pc.local:3000')).toBe(true);
  vi.setSystemTime(Date.now() + 120_000);
  await vi.advanceTimersByTimeAsync(3000);
  expect(close).toHaveBeenCalledOnce();
  expect(names).toEqual([names[0], names[0]]);
  expect(opened).toHaveLength(1);
  await lan.close();
  lan = controller(publish);
  await lan.start();
  expect(names).toEqual([names[0], names[0], names[0]]);
  expect(probe(opened[1], host)).toBe(true);
  expect(readFileSync(file, 'utf8')).toBe(saved);
  expect(readFileSync(`${file}.bookmark`, 'utf8')).toBe(identity);
});

it('restores a populated v2 manual binding and retries publication only once its bookmark can be persisted', async () => {
  await lan.close();
  const settings = { enabled: true, automatic: false, interfaceId: wifi.id, port: 4567 };
  const saved = { version: 2, revision: 14, settings, binding: wifi };
  writeFileSync(file, JSON.stringify(saved));
  const publish = vi.fn<PublishLanHostname>((_binding, _port, label, update) => {
    update(`${label}.local`);
    return { close: async () => {} };
  });
  lan = controller(publish);
  const bookmark = `${file}.bookmark`;
  mkdirSync(bookmark);
  await lan.start();
  expect(lan.status(true)).toMatchObject({ revision: 14, settings, runtime: { state: 'listening', hostname: { state: 'unavailable' } } });
  expect(publish).not.toHaveBeenCalled();
  expect(probe(opened[0], '192.168.1.5:4567')).toBe(true);
  expect(probe(opened[0], 'ore-fixture.local:4567')).toBe(true);
  rmdirSync(bookmark);
  writeFileSync(bookmark, 'damaged existing identity');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(publish).not.toHaveBeenCalled();
  expect(readFileSync(bookmark, 'utf8')).toBe('damaged existing identity');
  renameSync(bookmark, `${bookmark}.retained`);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(publish).toHaveBeenCalledOnce();
  const persisted = JSON.parse(readFileSync(bookmark, 'utf8'));
  expect(persisted).toEqual({ version: 1, id: expect.stringMatching(/^[a-f0-9]{12}$/) });
  expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(saved));
  expect(lan.status(true).runtime).toMatchObject({ url: `http://ore-${persisted.id}.local:4567` });
  expect(opened).toHaveLength(1);
  expect(lan.status(true)).not.toHaveProperty('bookmarkId');
});

it('keeps a disabled v2 file unchanged on startup and never publishes an uncommitted manual binding', async () => {
  await lan.close();
  const settings = { enabled: false, automatic: false, interfaceId: wifi.id, port: 4567 };
  const original = JSON.stringify({ version: 2, revision: 4, settings, binding: wifi });
  writeFileSync(file, original);
  const publish = vi.fn<PublishLanHostname>(() => ({ close: async () => {} }));
  lan = controller(publish);
  await lan.start();
  expect(readFileSync(file, 'utf8')).toBe(original);
  expect(existsSync(`${file}.bookmark`)).toBe(false);
  renameSync(file, `${file}.original`);
  mkdirSync(file);
  await expect(lan.save({ revision: 4, ...settings, enabled: true })).rejects.toThrow();
  expect(publish).not.toHaveBeenCalled();
  expect(existsSync(`${file}.bookmark`)).toBe(false);
  expect(lan.status(true)).toMatchObject({ revision: 4, settings, runtime: { state: 'off' } });
  expect(opened).toHaveLength(1);
  expect(opened[0].closed).toBe(true);
});

it('keeps IPv4 available if publication throws synchronously and retries without rebinding', async () => {
  await lan.close();
  let failedCallback: ((name: string | null) => void) | undefined;
  let failedName = '';
  const publish = vi.fn<PublishLanHostname>((_binding, _port, label, update) => {
    update(`${label}.local`);
    return { close: async () => {} };
  }).mockImplementationOnce((_binding, _port, label, update) => {
    failedCallback = update;
    failedName = `${label}.local`;
    throw new Error('Cannot start publication');
  });
  lan = controller(publish);
  await lan.start();
  expect((await enable()).runtime).toMatchObject({ state: 'listening', hostname: { localized: { key: 'lan_settings.hostname_publish_failed' } } });
  failedCallback?.(failedName);
  expect(probe(opened[0], `${failedName}:3000`)).toBe(false);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(publish).toHaveBeenCalledTimes(2);
  expect(lan.status(true).runtime).toMatchObject({ hostname: { state: 'available' } });
  expect(opened).toHaveLength(1);
});

it('revokes stale numeric-address authority on network changes and disable, including IP-only service', async () => {
  hostname = async () => '';
  await enable();
  expect(probe(opened[0], '192.168.1.5:3000')).toBe(true);
  available = [{ ...wifi, id: 'en0:192.168.1.9', address: '192.168.1.9' }];
  expect(probe(opened[0], '192.168.1.5:3000')).toBe(false);
  await lan.refresh();
  expect(probe(opened[0], '192.168.1.5:3000')).toBe(false);
  expect(probe(opened[1], '192.168.1.5:3000')).toBe(false);
  expect(probe(opened[1], 'ore-fixture.local:3000')).toBe(false);
  expect(probe(opened[1], '192.168.1.9:3000')).toBe(true);
  await lan.save({ revision: 1, enabled: false, automatic: true, interfaceId: null, port: 3000 });
  expect(probe(opened[1], '192.168.1.9:3000')).toBe(false);
});

it.each(['shutdown', 'network'])('does not bind after hostname discovery outlives %s authority', async invalidation => {
  let entered: () => void = () => {};
  const reading = new Promise<void>(resolve => { entered = resolve; });
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  hostname = async () => { entered(); await gate; return ''; };
  const enabling = enable();
  await reading;
  const stopping = invalidation === 'shutdown' ? lan.close() : Promise.resolve();
  if (invalidation === 'network') available = [];
  release();
  await Promise.all([enabling, stopping]);
  expect(opened).toHaveLength(0);
  expect(lan.status(true).runtime).not.toHaveProperty('ipv4Url');
});

it.each([true, false])('keeps bind failure distinct from hostname metadata failure in automatic=%s mode', async automatic => {
  hostname = async () => '';
  bindError = Object.assign(new Error('Occupied fixture port'), { code: 'EADDRINUSE' });
  if (automatic) {
    const result = await enable();
    expect(result.runtime).toMatchObject({ state: 'unavailable', message: expect.stringContaining('occupied') });
    expect(result.runtime).not.toHaveProperty('ipv4Url');
    expect(result.revision).toBe(1);
  } else {
    await expect(lan.save({ revision: 0, enabled: true, automatic: false, interfaceId: wifi.id, port: 4567 })).rejects.toThrow('occupied');
    expect(lan.status(true).runtime).toEqual({ state: 'off' });
    expect(lan.status(true).revision).toBe(0);
  }
  expect(opened).toHaveLength(0);
});
