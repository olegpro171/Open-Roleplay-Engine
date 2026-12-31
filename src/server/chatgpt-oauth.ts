import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { message } from '../shared/localization.js';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const firstRegistration = 'dynamic_agent_client';
const direct = 'chatgpt.tokens.use.direct';
const secret = z.string().min(1).max(65536);
const canInvoke = (scopes: string[]) => scopes.includes(direct) && scopes.includes('resource.invoke');
const credentialsSchema = z.object({
  access: secret, refresh: secret, identity: secret, scopes: z.array(z.string()).refine(canInvoke), expiresAt: z.int().positive(),
});
type Credentials = z.infer<typeof credentialsSchema>;
export const registrationSchema = z.object({
  id: z.uuid(), client: secret, subject: secret, email: z.string().optional(), credentials: credentialsSchema.optional(),
  needsConsent: z.boolean().optional(),
});
export type Registration = z.infer<typeof registrationSchema>;
export const authFailed = () => new AppError(409, 'chatgpt_auth_failed', message('chatgpt.auth_failed'));
export const signInRequired = () => new AppError(409, 'chatgpt_sign_in_required', message('chatgpt.sign_in_required'));

const random = () => randomBytes(32).toString('base64url');
export function authorization(hostId: string, redirect: string, prior?: Pick<Registration, 'client' | 'needsConsent'>) {
  const state = random(), nonce = random(), verifier = random();
  const params = new URLSearchParams({
    client_id: prior?.client ?? firstRegistration,
    ext_agent_host_id: hostId, response_type: 'code', scope: 'openid profile email offline_access resource.invoke ' + direct,
    resource, redirect_uri: redirect, state, nonce, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  // Use OpenAI's account chooser on return. No token hints cross the ORE API.
  if (!prior) params.set('agent_name_hint', 'Open Roleplay Engine');
  if (prior?.needsConsent) params.set('prompt', 'consent');
  return { state, nonce, verifier, redirect, client: prior?.client, url: issuer + '/api/accounts/authorize?' + params };
}

const jwtHeader = z.object({ alg: z.literal('RS256'), kid: secret });
const claimsSchema = z.object({
  iss: z.literal(issuer), aud: z.union([secret, z.array(secret).nonempty()]), azp: secret.optional(), sub: secret,
  nonce: secret, exp: z.int(), nbf: z.int().optional(), email: z.string().max(320).optional(),
});
const rsa = z.object({ kty: z.literal('RSA'), e: secret, n: secret, kid: secret, use: z.literal('sig').optional(), alg: z.literal('RS256').optional() });
const keySet = z.object({ keys: z.array(z.unknown()) });

async function verifyIdentity(jwt: string, client: string, nonce: string, signal: AbortSignal) {
  const parts = jwt.split('.');
  if (parts.length !== 3 || parts.some(part => !/^[a-zA-Z0-9_-]+$/.test(part))) throw authFailed();
  const [header, payload, signature] = parts;
  const { kid } = jwtHeader.parse(JSON.parse(Buffer.from(header, 'base64url').toString()));
  const response = await fetch(issuer + '/.well-known/jwks.json', { signal, redirect: 'error' });
  if (!response.ok) throw authFailed();
  const { keys } = keySet.parse(await response.json());
  const key = keys.map(value => rsa.safeParse(value).data).find(value => value?.kid === kid);
  if (!key || !verify('RSA-SHA256', Buffer.from(header + '.' + payload),
    createPublicKey({ key, format: 'jwk' }), Buffer.from(signature, 'base64url'))) throw authFailed();
  const claims = claimsSchema.parse(JSON.parse(Buffer.from(payload, 'base64url').toString()));
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const now = Date.now() / 1000;
  if (!audience.includes(client) || ((claims.azp || audience.length > 1) && claims.azp !== client)
    || claims.nonce !== nonce || claims.exp <= now || (claims.nbf !== undefined && claims.nbf > now)) throw authFailed();
  return claims;
}

const tokenResponse = z.object({
  token_type: z.string().toLowerCase().pipe(z.literal('bearer')), expires_in: z.int().positive(),
  access_token: secret, refresh_token: secret.optional(), id_token: secret.optional(), scope: z.string().optional(),
});
const terminalRefresh = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired',
  'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);
const tokenError = z.object({ error: z.union([z.string(), z.object({ code: z.string() })]) });

function requestTokens(form: Record<string, string>, signal: AbortSignal) {
  return fetch(issuer + '/api/accounts/oauth/token', {
    method: 'POST', body: new URLSearchParams({ ...form, resource }), signal, redirect: 'error',
  });
}

async function readTokens(response: Response, grant: 'authorization_code' | 'refresh_token') {
  const body: unknown = await response.json();
  if (response.ok) return tokenResponse.parse(body);
  const error = tokenError.safeParse(body).data?.error;
  const code = typeof error === 'string' ? error : error?.code;
  if ((response.status === 400 || response.status === 401) && code
    && (grant === 'refresh_token' ? terminalRefresh.has(code) : code === 'invalid_grant')) return null;
  throw authFailed();
}

function credentials(tokens: z.infer<typeof tokenResponse>, identity: string, prior?: Credentials): Credentials | undefined {
  const scopes = tokens.scope === undefined ? prior?.scopes : tokens.scope.split(/\s+/);
  if (!scopes || !canInvoke(scopes)) return undefined;
  return credentialsSchema.parse({
    access: tokens.access_token, refresh: tokens.refresh_token, identity, scopes, expiresAt: Date.now() + 1000 * tokens.expires_in,
  });
}

export async function completeAuthorization(params: URLSearchParams, attempt: ReturnType<typeof authorization>,
  prior: Registration | undefined, signal: AbortSignal) {
  const client = params.get('client_id') ?? attempt.client;
  const code = params.get('code');
  if (params.has('error') || params.getAll('code').length !== 1 || !code || params.getAll('client_id').length > 1
    || !client || client === firstRegistration || (attempt.client && attempt.client !== client)) throw authFailed();
  const response = await requestTokens({
    grant_type: 'authorization_code', client_id: client, code, code_verifier: attempt.verifier, redirect_uri: attempt.redirect,
  }, signal);
  const result = await readTokens(response, 'authorization_code');
  if (!result) return { expiredCode: true as const, client };
  if (!result.id_token) throw authFailed();
  const identity = await verifyIdentity(result.id_token, client, attempt.nonce, signal);
  if (prior && prior.subject !== identity.sub) throw authFailed();
  return { subject: identity.sub, client, email: identity.email, credentials: credentials(result, result.id_token) };
}

// A response can contain credentials even in an error field. Only surface
// authored descriptions and the HTTP status, including for non-JSON errors.
function renewalFailure(signal: AbortSignal, response: Response | undefined, error: unknown) {
  if (signal.reason?.name === 'TimeoutError' || (error instanceof DOMException && error.name === 'TimeoutError')) {
    return message('chatgpt.refresh_timeout');
  }
  if (signal.aborted) return message('chatgpt.refresh_failed');
  if (response && !response.ok && response.status) {
    const { status } = response;
    if (status === 429) return message('chatgpt.refresh_rate_limit');
    if (status === 408 || status === 504) return message('chatgpt.refresh_http_timeout', { status });
    if (status >= 500) return message('chatgpt.refresh_service', { status });
    return message('chatgpt.refresh_http', { status });
  }
  if (error instanceof SyntaxError || error instanceof z.ZodError) return message('chatgpt.refresh_invalid');
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause instanceof Error && 'code' in cause) {
    switch (cause.code) {
      case 'EAI_AGAIN':
      case 'ENOTFOUND': return message('chatgpt.refresh_dns');
      case 'ETIMEDOUT':
      case 'UND_ERR_CONNECT_TIMEOUT': return message('chatgpt.refresh_timeout');
      case 'ECONNRESET': return message('chatgpt.refresh_reset');
      case 'ECONNREFUSED': return message('chatgpt.refresh_refused');
    }
  }
  return message('chatgpt.refresh_connection');
}

export async function renew(client: string, prior: Credentials, signal: AbortSignal) {
  let response: Response | undefined;
  try {
    response = await requestTokens({ grant_type: 'refresh_token', client_id: client, refresh_token: prior.refresh }, signal);
    const result = await readTokens(response, 'refresh_token');
    return result && credentials(result, prior.identity, prior);
  } catch (error) {
    throw new AppError(409, 'chatgpt_auth_failed', renewalFailure(signal, response, error));
  }
}

const discovery = z.object({ issuer: z.literal(issuer), revocation_endpoint: z.url() });
export async function revoke(client: string, refresh: string, signal: AbortSignal) {
  for (let i = 0; i < 2; i++) {
    try {
      if (i) await delay(300, undefined, { signal });
      const options = { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), redirect: 'error' } as const;
      const info = await fetch(issuer + '/.well-known/openid-configuration', options);
      if (!info.ok) continue;
      const endpoint = new URL(discovery.parse(await info.json()).revocation_endpoint);
      if (endpoint.origin !== issuer || endpoint.username || endpoint.password) return false;
      const result = await fetch(endpoint.href, {
        ...options, method: 'POST', body: new URLSearchParams({ token: refresh, token_type_hint: 'refresh_token', client_id: client }),
      });
      await result.body?.cancel();
      if (result.status < 500) return result.status === 200;
    } catch { if (signal.aborted) break; }
  }
  return false;
}
