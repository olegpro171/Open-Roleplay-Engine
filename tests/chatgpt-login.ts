import { generateKeyPairSync, sign } from 'node:crypto';
import { vi } from 'vitest';

const issuer = 'https://auth.openai.com';
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const requestCallback = fetch;

/** Install after any mock provider. Only the OAuth origin is intercepted.
 * The browser return uses a real HTTP loopback socket. */
export class ChatGPTLoginMock {
  client = 'oaiapp_synthetic';
  scope = 'openid profile email resource.invoke offline_access chatgpt.tokens.use.direct';
  claims: Record<string, unknown> = {};
  nonce = '';
  invalidateSignature = false;
  expiresIn = 3600;
  expiredCode = false;
  exchanges: URLSearchParams[] = [];
  requests: string[] = [];
  revocation: URLSearchParams[] = [];
  revokeStatus = 200;
  refresh = async () => Response.json({
    access_token: 'new-access', refresh_token: 'new-refresh', token_type: 'Bearer', expires_in: 3600,
  });

  install() {
    const current = fetch;
    const prior = vi.isMockFunction(current) ? current.getMockImplementation() : current;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      const target = new URL(url instanceof Request ? url.url : url);
      if (target.origin !== issuer) {
        if (!prior || prior === requestCallback) throw new Error('Missing provider mock');
        return prior(url, options);
      }
      this.requests.push(target.pathname);
      if (options?.redirect !== 'error') throw new Error('Unexpected redirect policy');
      if (target.pathname === '/.well-known/jwks.json') {
        return Response.json({ keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'mock' }] });
      }
      if (target.pathname === '/.well-known/openid-configuration') {
        return Response.json({ issuer, revocation_endpoint: issuer + '/api/accounts/oauth/revoke' });
      }
      if (options?.method !== 'POST' || !(options.body instanceof URLSearchParams)) return Response.error();
      const body = options.body;
      if (target.pathname === '/api/accounts/oauth/revoke') {
        this.revocation.push(body);
        return new Response(null, { status: this.revokeStatus });
      }
      if (target.pathname !== '/api/accounts/oauth/token') return Response.error();
      this.exchanges.push(body);
      if (body.get('grant_type') === 'refresh_token') return this.refresh();
      if (this.expiredCode) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      const header = encode({ kid: 'mock', alg: 'RS256' });
      const claims = encode({
        iss: issuer, aud: this.client, sub: 'subject', email: 'reader@example.org', exp: Math.floor(Date.now() / 1000) + 3600,
        nonce: this.nonce, ...this.claims,
      });
      const jwt = header + '.' + claims;
      const signature = sign('RSA-SHA256', Buffer.from(jwt + (this.invalidateSignature ? 'wrong' : '')), keys.privateKey);
      return Response.json({
        access_token: 'access-token', refresh_token: 'refresh-token', token_type: 'Bearer', expires_in: this.expiresIn,
        id_token: jwt + '.' + signature.toString('base64url'), scope: this.scope,
      });
    });
    return this;
  }

  async finish(url: string, override: Record<string, string> = {}) {
    const request = new URL(url).searchParams;
    this.nonce = request.get('nonce')!;
    const callback = new URL(request.get('redirect_uri')!);
    if (callback.hostname !== '127.0.0.1') throw new Error('Expected a loopback callback');
    callback.search = new URLSearchParams({
      code: 'authorization-code', state: request.get('state')!,
      ...(request.get('client_id') === 'dynamic_agent_client' ? { client_id: this.client } : {}), ...override,
    }).toString();
    return requestCallback(callback, { redirect: 'manual' });
  }
}
