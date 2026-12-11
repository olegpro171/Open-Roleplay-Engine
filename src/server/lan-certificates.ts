import { createPrivateKey, generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { normalizeLocalHostname } from './lan-hostname.js';
import { isPrivateIPv4 } from './lan-policy.js';

const day = 86_400_000;
const authorityFile = 'authority.json';
const installRetries = 3;
const installRetryDelay = 100;
const authoritySchema = z.object({
  version: z.literal(1),
  root: z.string(),
  issuer: z.string(),
  key: z.string(),
}).strict();
type Authority = z.infer<typeof authoritySchema>;
const newKey = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;

async function generateAuthority(now: number): Promise<Authority> {
  const { issueLanCertificate } = await import('./lan-x509.js');
  const id = randomBytes(6).toString('hex');
  const rootName = `ORE Phone Access ${id}`;
  const issuerName = `ORE Local Issuer ${id}`;
  const rootKey = newKey();
  const issuerKey = newKey();
  const start = now - day;
  const end = now + 3650 * day;
  const root = await issueLanCertificate(rootName, rootKey, rootName, rootKey, start, end, { kind: 'root' });
  const issuer = await issueLanCertificate(issuerName, issuerKey, rootName, rootKey, start, end, { kind: 'issuer' });
  // Only this constrained issuer survives initialization. Some trust stores
  // ignore constraints on a trust anchor, so the retained signing key belongs to an intermediate.
  return { version: 1, root: root.toString(), issuer: issuer.toString(),
    key: issuerKey.export({ format: 'pem', type: 'pkcs8' }).toString() };
}

async function renameAuthority(source: string, destination: string) {
  for (let attempt = 0; ; attempt++) {
    try { renameSync(source, destination); return; }
    catch (error) {
      if (process.platform !== 'win32' || attempt >= installRetries || !(error instanceof Error)
          || !('code' in error) || !['EPERM', 'EACCES', 'EBUSY'].includes(String(error.code))) throw error;
      // Windows readers can briefly hold a handle without delete sharing.
      await delay(installRetryDelay);
    }
  }
}

async function loadOrCreateAuthority(directory: string): Promise<Authority> {
  if (!lstatSync(directory, { throwIfNoEntry: false })) {
    const staging = mkdtempSync(`${directory}.install-`);
    try {
      const authority = await generateAuthority(Date.now());
      writeFileSync(join(staging, authorityFile), JSON.stringify(authority), { flag: 'wx', mode: 0o600, flush: true });
      // Atomically publish both private key and certificate chain.
      try { await renameAuthority(staging, directory); }
      catch (error) {
        // Another initializer can publish its complete directory first.
        if (!lstatSync(directory, { throwIfNoEntry: false })) throw error;
      }
    } finally { await rm(staging, { recursive: true, force: true, maxRetries: installRetries, retryDelay: installRetryDelay }); }
  }
  return readRecord(directory);
}

function readRecord(directory: string) {
  if (!lstatSync(directory).isDirectory()) throw new Error('Invalid LAN authority directory.');
  const file = join(directory, authorityFile);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 32_768) throw new Error('Invalid LAN certificate authority.');
  return authoritySchema.parse(JSON.parse(readFileSync(file, 'utf8')));
}

async function readAuthority(directory: string) {
  const record = await loadOrCreateAuthority(directory);
  const root = new X509Certificate(record.root);
  const issuer = new X509Certificate(record.issuer);
  const key = createPrivateKey(record.key);
  if (!root.ca || !issuer.ca || !root.verify(root.publicKey) || !issuer.checkIssued(root)
      || !issuer.verify(root.publicKey) || !issuer.checkPrivateKey(key) || !/^CN=ORE Local Issuer [a-f0-9]{12}$/.test(issuer.subject)) {
    throw new Error('Invalid LAN certificate authority.');
  }
  return { root, issuer, key, issuerName: issuer.subject.slice(3) };
}

export function createLanCertificates(directory: string) {
  let authority: ReturnType<typeof readAuthority> | undefined;
  let cached: { names: string; validFrom: number; renewAt: number; tls: { key: string; cert: string } } | undefined;

  async function currentAuthority() {
    authority ??= readAuthority(directory).catch(error => { authority = undefined; throw error; });
    const loaded = await authority;
    const now = Date.now();
    if (now < loaded.issuer.validFromDate.getTime() || now >= loaded.issuer.validToDate.getTime()) {
      throw new Error('LAN certificate authority is outside its validity period.');
    }
    return loaded;
  }

  return {
    exists() { return !!lstatSync(directory, { throwIfNoEntry: false }); },
    fingerprint() {
      if (!lstatSync(directory, { throwIfNoEntry: false })) return null;
      return new X509Certificate(readRecord(directory).root).fingerprint256;
    },
    async replace(prepareRevision: (fingerprint: string) => void) {
      if (!lstatSync(directory).isDirectory()) throw new Error('Invalid LAN authority directory.');
      const record = await generateAuthority(Date.now());
      const temp = join(directory, 'authority.next');
      rmSync(temp, { force: true });
      try {
        writeFileSync(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true });
        prepareRevision(new X509Certificate(record.root).fingerprint256);
        await renameAuthority(temp, join(directory, authorityFile));
      } catch (error) {
        rmSync(temp, { force: true });
        throw error;
      }
      authority = undefined;
      cached = undefined;
    },
    remove() {
      if (!lstatSync(directory, { throwIfNoEntry: false })) return;
      if (!lstatSync(directory).isDirectory()) throw new Error('Invalid LAN authority directory.');
      rmSync(join(directory, 'authority.next'), { force: true });
      rmSync(join(directory, authorityFile), { force: true });
      rmdirSync(directory);
      authority = undefined;
      cached = undefined;
    },
    async publicRoot() { return (await currentAuthority()).root.toString(); },
    async forHostname(hostname: string | null, ipv4: string, computerName?: string | null) {
      const dns = [...new Set([hostname, computerName].filter((name): name is string => name != null))];
      if (dns.some(name => normalizeLocalHostname(name) !== name) || !(ipv4 === '127.0.0.1' || isPrivateIPv4(ipv4))) {
        throw new Error('Invalid LAN certificate identity.');
      }
      const ca = await currentAuthority();
      const names = JSON.stringify([dns, ipv4]);
      const now = Date.now();
      if (cached && cached.names === names && now >= cached.validFrom && now < cached.renewAt) return cached.tls;
      const { issueLanCertificate } = await import('./lan-x509.js');
      const key = newKey();
      const end = Math.min(now + 90 * day, ca.issuer.validToDate.getTime());
      const leaf = await issueLanCertificate(null, key, ca.issuerName, ca.key,
        now - 5 * 60_000, end, { kind: 'server', dns, ipv4 });
      const tls = { key: key.export({ format: 'pem', type: 'pkcs8' }).toString(), cert: leaf.toString() + ca.issuer.toString() };
      cached = { names, validFrom: leaf.validFromDate.getTime(), renewAt: Math.min(now + 60 * day, end), tls };
      return tls;
    },
  };
}
