import dgram, { type Socket } from 'node:dgram';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os, { type NetworkInterfaceInfoIPv4 } from 'node:os';
import { join } from 'node:path';
import { DNSPacket } from '@homebridge/ciao/lib/coder/DNSPacket.js';
import { ARecord } from '@homebridge/ciao/lib/coder/records/ARecord.js';
import { afterEach, expect, it, vi } from 'vitest';
import { LanAccess } from '../src/server/lan.js';
import { passwordStatus } from './support/lan-password.js';
import { publishLanHostname } from '../src/server/lan-publication.js';

const binding = { id: 'Wi-Fi:192.168.14.20', name: 'Wi-Fi', address: '192.168.14.20', netmask: '255.255.255.0', prefix: 24 };
const multicast = '224.0.0.251';
const phone = { address: '192.168.14.72', family: 'IPv4', port: 52345 };
const bookmarkLabel = 'ore-abc123def456';
const hostname = 'ore-abc123def456.local';

function ipv4(address: string, internal = false): NetworkInterfaceInfoIPv4 {
  return { family: 'IPv4', address, internal, netmask: binding.netmask, cidr: `${address}/24`, mac: '02:00:00:00:00:01' };
}

interface Datagram {
  payload: Buffer;
  source: string;
  address: string;
  port: number;
}

// Only UDP and the OS interface inventory are replaced. Ciao builds, decodes and answers real DNS packets.
class MemorySocket extends EventEmitter {
  port = 0;
  boundAddress = '0.0.0.0';
  membership?: string;
  multicastInterface?: string;
  closed = false;
  constructor(private sockets: MemorySocket[], private datagrams: Datagram[],
    private deliverVerifierReply: (payload: Buffer) => Buffer | undefined, private multicastLoopback: boolean) { super(); }

  bind(port: number, addressOrCallback?: string | (() => void), callback?: () => void) {
    this.port = port || 54000 + this.sockets.indexOf(this);
    if (typeof addressOrCallback === 'string') this.boundAddress = addressOrCallback;
    queueMicrotask(() => {
      this.emit('listening');
      (typeof addressOrCallback === 'function' ? addressOrCallback : callback)?.();
    });
    return this;
  }

  address() { return { address: this.boundAddress, port: this.port, family: 'IPv4' }; }
  addMembership(_group: string, address: string) { this.membership = address; }
  setMulticastInterface(address: string) { this.multicastInterface = address; }
  setRecvBufferSize() {}
  setMulticastTTL() {}
  setTTL() {}
  setMulticastLoopback() {}
  unref() { return this; }

  send(payload: Buffer, port: number, address: string, callback?: (error: Error | null) => void) {
    if (this.closed) throw new Error('Send from a closed test socket');
    const source = this.multicastInterface ?? this.boundAddress;
    this.datagrams.push({ payload, source, address, port });
    queueMicrotask(() => {
      callback?.(null);
      for (const socket of this.sockets) {
        if (socket === this || socket.closed || socket.port !== port) continue;
        if (address === multicast) {
          if (!this.multicastLoopback || socket.membership !== source) continue;
        } else if (socket.boundAddress !== address && socket.membership !== address) continue;
        const received = this.port === 5353 && address === binding.address ? this.deliverVerifierReply(payload) : payload;
        if (received) socket.emit('message', received, { address: source, port: this.port, family: 'IPv4', size: received.length });
      }
    });
  }

  close() {
    this.closed = true;
    this.emit('close');
  }
}

function phoneAddressQuery(hostname: string) {
  // Transaction 0x7531, standard query with a single IN A question from an ephemeral UDP port.
  const header = Buffer.from('753100000001000000000000', 'hex');
  const labels = hostname.split('.').map(label => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]));
  return Buffer.concat([header, ...labels, Buffer.from([0, 0, 1, 0, 1])]);
}

function installNetwork(deliverVerifierReply: (payload: Buffer) => Buffer | undefined = payload => payload, multicastLoopback = true) {
  const sockets: MemorySocket[] = [];
  const datagrams: Datagram[] = [];
  const families = new Set<string>();
  vi.spyOn(os, 'networkInterfaces').mockReturnValue({
    Ethernet: [ipv4('10.9.8.7')],
    'Wi-Fi': [ipv4(binding.address), { family: 'IPv6', address: 'fe80::a', internal: false,
      netmask: 'ffff:ffff:ffff:ffff::', cidr: 'fe80::a/64', scopeid: 4, mac: '02:00:00:00:00:01' }],
    Loopback: [ipv4('127.0.0.1', true)],
  });
  vi.spyOn(dgram, 'createSocket').mockImplementation((options, listener) => {
    families.add(typeof options === 'string' ? options : options.type);
    const socket = new MemorySocket(sockets, datagrams, deliverVerifierReply, multicastLoopback);
    if (listener) socket.on('message', listener);
    sockets.push(socket);
    // dgram's public type also includes kernel operations outside this transport boundary.
    return socket as unknown as Socket;
  });
  syncBuiltinESMExports();
  return { sockets, datagrams, families };
}

afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
});

it('publishes the same bookmark across restarts through the default LAN settings path', async () => {
  const { sockets } = installNetwork();
  const directory = mkdtempSync(join(os.tmpdir(), 'ore-windows-publication-'));
  const file = join(directory, 'lan.json');
  const settings = { automatic: false, interfaceId: binding.id, port: 3000 };
  const listen = async () => ({ setIdentity: () => {}, close: async () => {} });
  let lan = new LanAccess(file, () => {}, { passwordStatus, listen });
  const readyUrl = () => vi.waitFor(() => {
    const runtime = lan.status(true).runtime;
    if (runtime.state !== 'listening' || runtime.hostname.state !== 'available') throw new Error('Waiting for LAN bookmark');
    expect(runtime.ipv4Url).toBe('https://192.168.14.20:3000');
    expect(runtime.hostname.url).toMatch(/^https:\/\/ore-[0-9a-f]{12}\.local:3000$/);
    return runtime.hostname.url;
  }, { timeout: 9000 });
  try {
    await lan.start();
    expect(lan.status(true).runtime).toEqual({ state: 'off' });
    expect(sockets).toHaveLength(0);
    await lan.save({ ...settings, revision: 0, enabled: true });
    const bookmark = await readyUrl();
    expect(sockets.some(socket => !socket.closed && socket.membership === binding.address)).toBe(true);
    await lan.close();
    expect(sockets.every(socket => socket.closed)).toBe(true);

    lan = new LanAccess(file, () => {}, { passwordStatus, listen });
    await lan.start();
    expect(await readyUrl()).toBe(bookmark);
    expect(sockets.some(socket => !socket.closed && socket.membership === binding.address)).toBe(true);
    expect((await lan.save({ ...settings, revision: 1, enabled: false })).runtime).toEqual({ state: 'off' });
    expect(sockets.every(socket => socket.closed)).toBe(true);
  } finally {
    try { await lan.close(); } finally { rmSync(directory, { recursive: true, force: true }); }
  }
}, 25_000);

it('answers a phone hostname lookup with the selected IPv4 and withdraws its address on close', async () => {
  const { sockets, datagrams, families } = installNetwork();
  const changes = vi.fn<(hostname: string | null) => void>();
  const publication = publishLanHostname(binding, 3000, bookmarkLabel, changes);
  try {
    await vi.waitFor(() => expect(changes).toHaveBeenLastCalledWith(hostname), { timeout: 9000 });
    const responder = sockets.find(socket => socket.membership === binding.address && socket.port === 5353);
    expect(responder).toBeDefined();
    expect(sockets.some(socket => socket.membership === '10.9.8.7')).toBe(false);
    const question = phoneAddressQuery(hostname);
    responder!.emit('message', question, { ...phone, size: question.length });
    const reply = await vi.waitFor(() => {
      const datagram = datagrams.find(entry => entry.address === phone.address && entry.port === phone.port);
      if (!datagram) throw new Error('Waiting for unicast phone reply');
      expect(datagram.source).toBe(binding.address);
      return DNSPacket.decode(phone, datagram.payload);
    });
    expect(reply.id).toBe(0x7531);
    expect([...reply.questions.values()]).toMatchObject([{ name: `${hostname}.`, type: 1 }]);
    expect([...reply.answers.values()]).toMatchObject([{ name: `${hostname}.`, type: 1, ipAddress: binding.address }]);
  } finally {
    await publication.close();
  }
  expect([...families]).toEqual(['udp4']);
  const multicastPackets = datagrams.filter(entry => entry.address === multicast);
  expect([...new Set(multicastPackets.map(entry => entry.source))]).toEqual([binding.address]);
  const records = multicastPackets.flatMap(({ payload }) => {
    const packet = DNSPacket.decode(phone, payload);
    return [...packet.answers.values(), ...packet.authorities.values(), ...packet.additionals.values()];
  });
  expect(records.some(record => record.type === 28)).toBe(false);
  const addressRecords = records.filter(record => record.type === 1);
  expect([...new Set(addressRecords.map(record => record.dataAsString()))]).toEqual([binding.address]);
  expect(addressRecords.some(record => record.name === `${hostname}.` && record.ttl === 0)).toBe(true);
  expect(sockets.every(socket => socket.closed)).toBe(true);
}, 15_000);

it('withdraws when another device owns the saved name and reclaims that same name once the conflict is gone', async () => {
  const { datagrams, sockets } = installNetwork();
  const changes = vi.fn<(hostname: string | null) => void>();
  const publication = publishLanHostname(binding, 3000, bookmarkLabel, changes);
  try {
    // Inject the existing owner's answer after ORE's first probe, while Ciao is checking name ownership.
    await vi.waitFor(() => {
      expect(datagrams.some(entry => DNSPacket.decode(phone, entry.payload).authorities.size > 0)).toBe(true);
    }, { timeout: 5000 });
    const owner = '192.168.14.40';
    const conflict = DNSPacket.createDNSResponsePacketsFromRRSet({ answers: [new ARecord(`${hostname}.`, owner, true)] }).encode();
    const responder = sockets.find(socket => socket.membership === binding.address);
    responder!.emit('message', conflict, { address: owner, port: 5353, family: 'IPv4', size: conflict.length });
    await vi.waitFor(() => {
      expect(changes.mock.calls).toEqual([[null]]);
      expect(sockets.every(socket => socket.closed)).toBe(true);
    }, { timeout: 9000 });
    const packets = datagrams.map(entry => DNSPacket.decode(phone, entry.payload));
    const probedHosts = packets.flatMap(packet => [...packet.authorities.values()].filter(record => record.type === 1).map(record => record.name));
    expect(probedHosts).toContain(`${hostname}.`);
    expect(new Set(probedHosts).size).toBeGreaterThan(1);
    const claimedAddresses = packets.flatMap(packet => [...packet.answers.values(), ...packet.additionals.values()])
      .filter(record => record.type === 1 && record.ttl > 0);
    expect(claimedAddresses).toHaveLength(0);
  } finally {
    await publication.close();
  }
  const reclaimed = publishLanHostname(binding, 3000, bookmarkLabel, changes);
  try {
    await vi.waitFor(() => expect(changes.mock.calls).toEqual([[null], [hostname]]), { timeout: 9000 });
  } finally {
    await reclaimed.close();
  }
}, 20_000);

it('stops during address verification and ignores the outstanding positive reply', async () => {
  const hold = vi.fn((_reply: Buffer) => undefined);
  const { sockets } = installNetwork(hold);
  const changes = vi.fn<(hostname: string | null) => void>();
  const publication = publishLanHostname(binding, 3000, bookmarkLabel, changes);
  try {
    await vi.waitFor(() => expect(hold).toHaveBeenCalled(), { timeout: 9000 });
  } finally {
    await publication.close();
  }
  expect(sockets.every(socket => socket.closed)).toBe(true);
  const verifier = sockets.find(socket => socket.boundAddress === binding.address && socket.port >= 54000);
  const reply = hold.mock.calls[0][0];
  verifier!.emit('message', reply, { address: binding.address, port: 5353, family: 'IPv4', size: reply.length });
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(changes).not.toHaveBeenCalled();
}, 15_000);

it('verifies the selected address directly when multicast queries do not loop back to the responder', async () => {
  const { datagrams } = installNetwork(undefined, false);
  const changes = vi.fn<(hostname: string | null) => void>();
  const publication = publishLanHostname(binding, 3000, bookmarkLabel, changes);
  try {
    await vi.waitFor(() => expect(changes).toHaveBeenCalledWith(hostname), { timeout: 9000 });
    expect(datagrams.some(entry => entry.address === binding.address && entry.port === 5353)).toBe(true);
  } finally {
    await publication.close();
  }
}, 15_000);

it.each(['lost reply', 'wrong address'])('keeps the hostname unavailable after a %s to the address check', async failure => {
  const filter = vi.fn((reply: Buffer) => {
    if (failure === 'lost reply') return undefined;
    // Keep the response source, transaction, name, class and TTL, changing only the A record's RDATA.
    const from = Buffer.from([192, 168, 14, 20]);
    const index = reply.indexOf(from);
    expect(index).toBeGreaterThan(0);
    const copy = Buffer.from(reply);
    copy.set([10, 9, 8, 7], index);
    return copy;
  });
  const { sockets } = installNetwork(filter);
  const changes = vi.fn<(hostname: string | null) => void>();
  const publication = publishLanHostname(binding, 3000, bookmarkLabel, changes);
  try {
    await vi.waitFor(() => {
      expect(filter).toHaveBeenCalled();
      expect(sockets.some(socket => socket.port >= 54000 && socket.closed)).toBe(true);
      expect(changes).toHaveBeenCalledWith(null);
    }, { timeout: 9000 });
    expect(changes.mock.calls.every(([hostname]) => hostname === null)).toBe(true);
  } finally {
    await publication.close();
  }
}, 15_000);
