import 'reflect-metadata';
import { AsnConvert } from '@peculiar/asn1-schema';
import { NameConstraints, id_ce_nameConstraints } from '@peculiar/asn1-x509';
import { X509Certificate as ParsedCertificate } from '@peculiar/x509';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, connect } from 'node:tls';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLanCertificates } from '../src/server/lan-certificates.js';
import { LanAccess } from '../src/server/lan.js';
import { passwordStatus } from './support/lan-password.js';

let directory: string;
let path: string;
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'ore-pki-'));
  path = join(directory, 'tls');
});
afterEach(() => {
  vi.useRealTimers();
  vi.mocked(renameSync).mockReset();
  rmSync(directory, { recursive: true, force: true });
});

it.skipIf(process.platform !== 'win32')('publishes the authority after transient Windows sharing errors', async () => {
  vi.mocked(renameSync).mockImplementationOnce(() => { throw Object.assign(new Error('Sharing violation'), { code: 'EPERM' }); });
  const root = await createLanCertificates(path).publicRoot();
  expect(new X509Certificate(root).ca).toBe(true);
  expect(await createLanCertificates(path).publicRoot()).toBe(root);
  expect(readdirSync(directory)).toEqual(['tls']);
});

it.skipIf(process.platform !== 'win32')('cleans up an authority that could not be published and permits an explicit retry', async () => {
  const ca = createLanCertificates(path);
  const denied = Object.assign(new Error('Access denied'), { code: 'EACCES' });
  await vi.mocked(renameSync).withImplementation(() => { throw denied; }, async () => {
    await expect(ca.publicRoot()).rejects.toBe(denied);
  });
  expect(readdirSync(directory)).toEqual([]);
  const root = await ca.publicRoot();
  expect(await createLanCertificates(path).publicRoot()).toBe(root);
});

it('binds a short-lived server key to the local names and selected IP under a persistent installation CA', async () => {
  const ca = createLanCertificates(path);
  const root = new X509Certificate(await ca.publicRoot());
  const first = await ca.forHostname('ore-one.local', '192.168.4.7', 'computer.local');
  const leaf = new X509Certificate(first.cert);
  const issuer = new X509Certificate(first.cert.slice(first.cert.indexOf('-----END CERTIFICATE-----') + '-----END CERTIFICATE-----'.length).trim());
  expect(root.ca && issuer.ca && !leaf.ca).toBe(true);
  const restriction = new ParsedCertificate(issuer.toString()).getExtension(id_ce_nameConstraints);
  expect(restriction?.critical).toBe(true);
  if (!restriction) throw new Error('Expected name constraints on the retained issuer.');
  const permitted = AsnConvert.parse(restriction.value, NameConstraints).permittedSubtrees;
  expect(permitted?.map(({ base }) => base.dNSName ?? base.iPAddress)).toEqual([
    '.local', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.1/32',
  ]);
  expect(leaf.checkPrivateKey(createPrivateKey(first.key))).toBe(true);
  expect(issuer.verify(root.publicKey) && leaf.verify(issuer.publicKey)).toBe(true);
  expect(leaf.checkHost('ore-one.local')).toBe('ore-one.local');
  expect(leaf.checkHost('computer.local')).toBe('computer.local');
  expect(leaf.checkHost('another.local')).toBeUndefined();
  expect(leaf.checkIP('192.168.4.7')).toBe('192.168.4.7');
  expect(leaf.checkIP('192.168.4.8')).toBeUndefined();
  if (process.platform !== 'win32') {
    expect(statSync(path).mode & 0o077).toBe(0);
    expect(statSync(join(path, 'authority.json')).mode & 0o077).toBe(0);
  }

  const reopened = createLanCertificates(path);
  expect(await reopened.publicRoot()).toBe(await ca.publicRoot());
  const moved = new X509Certificate((await reopened.forHostname('ore-one.local', '192.168.4.8')).cert);
  expect(moved.verify(issuer.publicKey)).toBe(true);
  expect(moved.checkIP('192.168.4.8')).toBe('192.168.4.8');
  expect(moved.checkIP('192.168.4.7')).toBeUndefined();
  const otherRoot = await createLanCertificates(join(directory, 'other')).publicRoot();
  expect(issuer.verify(new X509Certificate(otherRoot).publicKey)).toBe(false);
});

it('keeps the installed authority and live identity if a replacement cannot commit', async () => {
  const ca = createLanCertificates(path);
  const original = await ca.publicRoot();
  const identity = await ca.forHostname(null, '127.0.0.1');
  await expect(ca.replace(() => { throw new Error('Settings write failed'); })).rejects.toThrow('Settings write failed');
  expect(await ca.forHostname(null, '127.0.0.1')).toEqual(identity);
  expect(await createLanCertificates(path).publicRoot()).toBe(original);
});

it.each([false, true])('preserves trust and revision across a blocked replacement and retry (settings also locked: %s)', async settingsLocked => {
  const file = join(directory, 'lan.json');
  const open = () => new LanAccess(file, () => {}, { passwordStatus, interfaces: () => [] });
  let lan = open();
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  try {
    await lan.start();
    const first = await lan.manageCertificate({ action: 'create', revision: 0 });
    const rotate = { action: 'replace', revision: first.revision };
    const root = await lan.publicRoot();
    await vi.mocked(renameSync).withImplementation((from, to) => {
      if (to === join(file + '.tls', 'authority.json') || (settingsLocked && to === file)) {
        throw Object.assign(new Error('File is busy'), { code: 'EBUSY' });
      }
      fs.renameSync(from, to);
    }, async () => { await expect(lan.manageCertificate(rotate)).rejects.toMatchObject({ code: 'lan_certificate_failed' }); });
    expect(lan.status(true).revision).toBe(first.revision);
    await lan.close();
    lan = open();
    await lan.start();
    expect(await lan.publicRoot()).toBe(root);
    const second = await lan.manageCertificate(rotate);
    expect(second.revision).toBe(first.revision + 1);
    expect(second.fingerprint).not.toBe(first.fingerprint);
    await expect(lan.manageCertificate(rotate)).rejects.toMatchObject({ code: 'lan_conflict' });
  } finally { await lan.close(); }
});

it('recovers the committed rotation when the settings file could not be updated', async () => {
  const file = join(directory, 'lan.json');
  const open = () => new LanAccess(file, () => {}, { passwordStatus, interfaces: () => [] });
  let lan = open();
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  try {
    await lan.start();
    const first = await lan.manageCertificate({ action: 'create', revision: 0 });
    const rotate = { action: 'replace', revision: first.revision };
    await vi.mocked(renameSync).withImplementation((from, to) => {
      if (to === file) throw Object.assign(new Error('Settings file locked'), { code: 'EACCES' });
      fs.renameSync(from, to);
    }, async () => {
      const second = await lan.manageCertificate(rotate);
      expect(second.revision).toBe(first.revision + 1);
      expect(second.fingerprint).not.toBe(first.fingerprint);
      await lan.close();
      lan = open();
      await lan.start();
      expect(lan.status(true)).toMatchObject({ revision: second.revision, fingerprint: second.fingerprint });
      await expect(lan.manageCertificate(rotate)).rejects.toMatchObject({ code: 'lan_conflict' });
    });
    const deleted = await lan.manageCertificate({ action: 'delete', revision: first.revision + 1 });
    expect(deleted).toMatchObject({ revision: first.revision + 2, hasCertificate: false });
  } finally { await lan.close(); }
});

it.skipIf(process.platform !== 'win32')('rotates after a transient sharing violation on the installed authority', async () => {
  const ca = createLanCertificates(path);
  const original = await ca.publicRoot();
  vi.mocked(renameSync).mockImplementationOnce(() => { throw Object.assign(new Error('File is busy'), { code: 'EPERM' }); });
  await ca.replace(() => {});
  const installed = await createLanCertificates(path).publicRoot();
  expect(installed).not.toBe(original);
  expect(await ca.publicRoot()).toBe(installed);
});

it('renews the leaf while preserving the installed trust anchor and rejects an expired issuer', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const start = new Date('2030-01-15T00:00:00Z').getTime();
  vi.setSystemTime(start);
  const ca = createLanCertificates(path);
  const root = await ca.publicRoot();
  const leaf = () => ca.forHostname(null, '10.0.0.2');
  const first = await leaf();
  expect(await leaf()).toEqual(first);
  vi.setSystemTime(start + 65 * 86_400_000);
  const second = await leaf();
  expect(second.key).not.toBe(first.key);
  expect(new X509Certificate(second.cert).validToDate.getTime()).toBeGreaterThan(new X509Certificate(first.cert).validToDate.getTime());
  vi.setSystemTime(start + 86_400_000);
  const afterRollback = new X509Certificate((await leaf()).cert);
  expect(afterRollback.validFromDate.getTime()).toBeLessThanOrEqual(Date.now());
  expect(afterRollback.validToDate.getTime()).toBeGreaterThan(Date.now());
  expect(await ca.publicRoot()).toBe(root);
  vi.setSystemTime(start + 3651 * 86_400_000);
  await expect(leaf()).rejects.toThrow();
});

it('refuses malformed trust material without replacing it or issuing arbitrary certificates', async () => {
  const ca = createLanCertificates(path);
  await expect(ca.forHostname('public.example', '10.0.0.2')).rejects.toThrow();
  await expect(ca.forHostname('ore-one.local', '8.8.8.8')).rejects.toThrow();
  await ca.publicRoot();
  const file = join(path, 'authority.json');
  writeFileSync(file, '{');
  await expect(createLanCertificates(path).forHostname('ore-one.local', '10.0.0.2')).rejects.toThrow();
  expect(readFileSync(file, 'utf8')).toBe('{');
});

it('accepts a root-verified TLS handshake for the IP alone when hostname discovery fails', async () => {
  const ca = createLanCertificates(path);
  const server = createServer(await ca.forHostname(null, '127.0.0.1'), peer => peer.end());
  const root = await ca.publicRoot();
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected loopback TCP listener.');
    const handshake = (servername?: string) => new Promise<void>((resolve, reject) => {
      const peer = connect({ host: '127.0.0.1', port: address.port, ca: root, servername },
        () => { peer.end(); resolve(); });
      peer.once('error', reject);
    });
    await handshake();
    await expect(handshake('unrelated.local')).rejects.toMatchObject({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

it('keeps a single trust anchor when two initializers race', async () => {
  const [one, two] = await Promise.all([
    createLanCertificates(path).publicRoot(), createLanCertificates(path).publicRoot(),
  ]);
  expect(one).toBe(two);
  expect(await createLanCertificates(path).publicRoot()).toBe(one);
});
