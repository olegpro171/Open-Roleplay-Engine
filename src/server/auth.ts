import { message } from '../shared/localization.js';
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { and, eq, gt, lte } from 'drizzle-orm';
import type { Store } from '../persistence/store.js';
import { owners, sessions } from '../persistence/schema.js';
import { AppError } from '../core/errors.js';

const derive = promisify(scrypt);
// Pre-HTTPS releases stored bare SHA-256 token hashes and could send the
// same session over the LAN in cleartext. No old row records its transport.
export const sessionHash = (value: string) => createHash('sha256').update('ore-session-v2\0').update(value).digest('hex');
export const sessionSeconds = 30 * 24 * 60 * 60;

export class Auth {
  private attempts = new Map<string, { count: number; until: number }>();
  constructor(private store: Store) {}
  setupRequired() { return !this.store.db.select().from(owners).get(); }
  ownerIdentity() {
    const owner = this.store.db.select({ salt: owners.salt }).from(owners).get();
    if (!owner) throw new AppError(401, 'login_required', message('errors.sign_in_to_continue'));
    return owner.salt;
  }
  authenticated(token?: string) {
    return Boolean(token && this.remainingSessionSeconds(token) > 0);
  }
  remainingSessionSeconds(token: string) {
    const session = this.store.db.select({ expiresAt: sessions.expiresAt }).from(sessions).where(eq(sessions.hash, sessionHash(token))).get();
    return session ? Math.max(0, Math.ceil((session.expiresAt - Date.now()) / 1000)) : 0;
  }
  renewSession(token: string) {
    const now = Date.now();
    const result = this.store.db.update(sessions).set({ expiresAt: now + sessionSeconds * 1000 })
      .where(and(eq(sessions.hash, sessionHash(token)), gt(sessions.expiresAt, now))).run();
    return result.changes > 0;
  }
  async setup(password: string) {
    if (!this.setupRequired()) throw new AppError(409, 'owner_exists', message("errors.an_owner_account_already_exists"));
    const salt = randomBytes(32).toString('hex');
    const hash = (await derive(password, salt, 64) as Buffer).toString('hex');
    if (!this.setupRequired()) throw new AppError(409, 'owner_exists', message("errors.an_owner_account_already_exists"));
    this.store.db.insert(owners).values({ id: 'owner', salt, hash }).run();
    return this.createSession();
  }
  async login(password: string, ip: string) {
    const attempt = this.attempts.get(ip);
    if (attempt && attempt.until > Date.now() && attempt.count >= 5) throw new AppError(429, 'too_many_attempts', message("errors.too_many_attempts_try_again_in_15_minutes"));
    // Count before awaiting the password hash, including simultaneous attempts.
    this.attempts.set(ip, { count: attempt && attempt.until > Date.now() ? attempt.count + 1 : 1, until: attempt && attempt.until > Date.now() ? attempt.until : Date.now() + 900_000 });
    const owner = this.store.db.select().from(owners).get();
    if (!owner) throw new AppError(401, 'login_failed', message("errors.set_up_the_owner_account_on_the_server"));
    const hash = await derive(password, owner.salt, 64) as Buffer;
    if (!timingSafeEqual(hash, Buffer.from(owner.hash, 'hex'))) throw new AppError(401, 'login_failed', message("errors.incorrect_password"));
    this.attempts.delete(ip);
    return this.createSession();
  }
  private createSession() {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    this.store.db.delete(sessions).where(lte(sessions.expiresAt, now)).run();
    this.store.db.insert(sessions).values({ hash: sessionHash(token), expiresAt: now + sessionSeconds * 1000 }).run();
    return token;
  }
  logout(token?: string) { if (token) this.store.db.delete(sessions).where(eq(sessions.hash, sessionHash(token))).run(); }
}
