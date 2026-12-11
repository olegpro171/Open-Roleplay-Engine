import 'reflect-metadata';
import { createPublicKey, randomBytes, X509Certificate, type KeyObject } from 'node:crypto';
import { AsnConvert } from '@peculiar/asn1-schema';
import { GeneralName, GeneralSubtree, GeneralSubtrees, NameConstraints, id_ce_nameConstraints } from '@peculiar/asn1-x509';
import {
  AuthorityKeyIdentifierExtension, BasicConstraintsExtension, ExtendedKeyUsage, ExtendedKeyUsageExtension, Extension,
  KeyUsageFlags, KeyUsagesExtension, SubjectAlternativeNameExtension, SubjectKeyIdentifierExtension, X509CertificateGenerator,
} from '@peculiar/x509';

function localNameConstraints() {
  const permitted = [new GeneralName({ dNSName: '.local' }),
    ...['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.1/32'].map(iPAddress => new GeneralName({ iPAddress }))];
  const constraints = new NameConstraints({ permittedSubtrees: new GeneralSubtrees(permitted.map(base => new GeneralSubtree({ base }))) });
  return new Extension(id_ce_nameConstraints, true, AsnConvert.serialize(constraints));
}

export type CertificateProfile =
  | { kind: 'root' | 'issuer' }
  | { kind: 'server'; dns: string[]; ipv4: string };

export async function issueLanCertificate(subject: string | null, subjectKey: KeyObject, issuer: string, issuerKey: KeyObject,
  notBefore: number, notAfter: number, profile: CertificateProfile): Promise<X509Certificate> {
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
  // Node's CryptoKey type also admits post-quantum usages outside the DOM
  // types used by x509. These ECDSA keys have only the requested WebCrypto usage.
  const webKey = (key: KeyObject, usage: 'sign' | 'verify') =>
    key.toCryptoKey(algorithm, usage === 'verify', [usage]) as CryptoKey;
  const publicKey = webKey(createPublicKey(subjectKey), 'verify');
  const issuerPublic = webKey(createPublicKey(issuerKey), 'verify');
  const signingKey = webKey(issuerKey, 'sign');
  const extensions: Extension[] = [
    await SubjectKeyIdentifierExtension.create(publicKey),
    await AuthorityKeyIdentifierExtension.create(issuerPublic),
    new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth]),
  ];
  if (profile.kind === 'server') {
    extensions.push(new BasicConstraintsExtension(false, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
      new SubjectAlternativeNameExtension([
        ...profile.dns.map(value => ({ type: 'dns' as const, value })),
        { type: 'ip', value: profile.ipv4 },
      ], true));
  } else {
    extensions.push(new BasicConstraintsExtension(true, profile.kind === 'root' ? 1 : 0, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true));
    if (profile.kind === 'issuer') extensions.push(localNameConstraints());
  }
  const cert = await X509CertificateGenerator.create({
    subject: subject === null ? '' : `CN=${subject}`, issuer: `CN=${issuer}`, publicKey, signingKey, signingAlgorithm: algorithm,
    serialNumber: randomBytes(16).toString('hex'), notBefore: new Date(notBefore), notAfter: new Date(notAfter), extensions,
  });
  return new X509Certificate(Buffer.from(cert.rawData));
}
