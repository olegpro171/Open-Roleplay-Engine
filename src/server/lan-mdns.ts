import { getResponder, type CiaoService } from '@homebridge/ciao';
import { DNSPacket } from '@homebridge/ciao/lib/coder/DNSPacket.js';
import { Question } from '@homebridge/ciao/lib/coder/Question.js';
import { ARecord } from '@homebridge/ciao/lib/coder/records/ARecord.js';
import { randomInt } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { setTimeout as delay } from 'node:timers/promises';
import type { PublishLanHostname } from './lan-publication.js';

const multicastGroup = '224.0.0.251';
const mdnsPort = 5353;

// Use a one-shot question from the selected address. OS hostname lookups can
// return local cache entries for every adapter, independently of this responder.
function answersForBinding(address: string, name: string, signal: AbortSignal): Promise<boolean> {
  const question = DNSPacket.createDNSQueryPacket({ questions: [new Question(name, 1)] });
  question.id = randomInt(1, 0x10000);
  const bytes = question.encode();
  const socket = createSocket('udp4');
  return new Promise(resolve => {
    let finished = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const timeout = setTimeout(() => finish(false), 2500);
    function finish(answered: boolean) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      clearTimeout(retry);
      signal.removeEventListener('abort', cancel);
      socket.close();
      resolve(answered);
    }
    const cancel = () => finish(false);
    signal.addEventListener('abort', cancel, { once: true });
    socket.once('error', cancel);
    socket.on('message', (buffer, peer) => {
      if (peer.address !== address || peer.port !== mdnsPort || buffer.length < 12 || buffer.length > 9000
        || buffer.readUInt16BE() !== question.id) return;
      try {
        const reply = DNSPacket.decode(peer, buffer);
        if (reply.type !== 1 || reply.opcode !== 0 || reply.rcode !== 0 || reply.flags.truncation) return;
        const records = [...reply.answers.values()].filter(record => record instanceof ARecord && record.getLowerCasedName() === name);
        if (records.length && records.every(record => record.class === 1 && record.ttl > 0 && record.dataAsString() === address)) finish(true);
      } catch { /* Ignore incomplete or unrelated DNS packets until the deadline. */ }
    });
    if (signal.aborted) { cancel(); return; }
    socket.bind(0, address, () => {
      if (finished) return;
      const sendDirect = () => {
        try { socket.send(bytes, mdnsPort, address, error => { if (error) cancel(); }); }
        catch { cancel(); }
      };
      // Some networks suppress multicast loopback. A direct reply from the
      // same responder also establishes that it serves this address record.
      retry = setTimeout(sendDirect, 1000);
      try {
        socket.setMulticastInterface(address);
        socket.setMulticastTTL(255);
        socket.setMulticastLoopback(true);
        socket.send(bytes, mdnsPort, multicastGroup, () => {});
      } catch { /* The direct question still runs if multicast is unavailable. */ }
    });
  });
}

export const advertiseBookmark: PublishLanHostname = (binding, port, bookmarkLabel, onChange) => {
  const stop = new AbortController();
  const name = `${bookmarkLabel}.local`;
  const fqdn = `${name}.`;
  // The interface name limits socket membership, and the address limits the
  // published records (including on machines with multiple addresses).
  const responder = getResponder({ interface: binding.name, advertiseIpv4: true, advertiseIpv6: false, disableIpv6: true });
  let service: CiaoService | undefined;
  let closing: Promise<void> | undefined;
  const deadline = setTimeout(failed, 15_000);
  deadline.unref();
  function close() {
    stop.abort();
    clearTimeout(deadline);
    return closing ??= (async () => {
      // destroy withdraws this service even if another listener briefly holds
      // a reference to the same responder. shutdown releases our reference.
      try { await service?.destroy(); } catch { /* The interface may already be gone. */ }
      try { await responder.shutdown(); } catch { /* Sockets close even when a goodbye fails. */ }
    })();
  }
  function failed() {
    if (stop.signal.aborted) return;
    void close();
    onChange(null);
  }
  async function publish() {
    service = responder.createService({ name: bookmarkLabel, hostname: bookmarkLabel, type: 'https', port,
      restrictedAddresses: [binding.address], disabledIpv6: true });
    // Keep the persisted bookmark through a conflict. An automatically renamed
    // service would send returning phones to a different hostname.
    service.on('hostname-change', () => { if (service?.getHostname().toLowerCase() !== fqdn) failed(); });
    await service.advertise();
    let ready = false;
    while (!stop.signal.aborted) {
      if (service.getHostname().toLowerCase() !== fqdn || !await answersForBinding(binding.address, fqdn, stop.signal)) {
        failed();
        return;
      }
      if (stop.signal.aborted) return;
      if (!ready) {
        ready = true;
        clearTimeout(deadline);
        onChange(name);
      }
      await delay(120_000, undefined, { signal: stop.signal, ref: false });
    }
  }
  void publish().catch(failed);
  return { close };
};
