import { BrandMark } from './BrandMark';
import type { Session } from '../workspace/sync/useSession';
import { useTextState, errorText, t, message as msg, useLocale } from '../localization/localization';
import { Icon } from '../ui/Icon';
import { useEffect, useId, useState } from 'react';
import { ownerPasswordMinLength, ownerPasswordMaxLength } from '../../shared/contracts';
import { api } from '../platform/api';

export function Login({ session, onLogin }: { session: Session; onLogin: () => Promise<void> }) {
  useLocale();
  const [password, setPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const passwordId = useId();
  const hintId = useId();
  useEffect(() => { setPasswordVisible(false); }, [session.setupRequired]);
  const [error, setError] = useTextState('');
  const [busy, setBusy] = useState(false);
  return <main className="login"><div className="login-card"><BrandMark /><h1>{session.setupRequired ? t("app.your_stories_start_here") : t("app.welcome_back")}</h1>{session.setupRequired && <p>{t("app.create_the_owner_password_on_the_server")}</p>}<form onSubmit={async (event) => {
    event.preventDefault(); setBusy(true); setError('');
    try { await api(session.setupRequired ? '/setup' : '/login', 'POST', { password }); setPassword(''); setPasswordVisible(false); await onLogin(); }
    catch (error) { setError(errorText(error, msg("app.could_not_sign_in"))); } finally { setBusy(false); }
  }}>
    <div className="owner-password-label">
      <label htmlFor={passwordId}>{t("app.owner_password")}</label>
      {session.setupRequired && <small id={hintId} className="muted">{t("app.owner_password_minimum", { minimum: ownerPasswordMinLength })}</small>}
    </div>
    <div className="password-input-row">
      <input id={passwordId} type={passwordVisible ? 'text' : 'password'} required
        aria-describedby={session.setupRequired ? hintId : undefined} minLength={ownerPasswordMinLength} maxLength={ownerPasswordMaxLength}
        autoComplete={session.setupRequired ? 'new-password' : 'current-password'} value={password} onChange={(event) => setPassword(event.target.value)} />
      <button type="button" className="secondary" aria-label={t(passwordVisible ? "app.hide_password" : "app.show_password")}
        title={t(passwordVisible ? "app.hide_password" : "app.show_password")} onClick={() => setPasswordVisible(value => !value)}>
        <Icon name={passwordVisible ? "EyeOffOutline" : "EyeOutline"} />
      </button>
    </div>
    {error && <p role="alert">{error}</p>}
    <button disabled={busy}>{busy ? t("app.opening") : session.setupRequired ? t("app.create_owner_account") : t("app.sign_in")}</button>
  </form></div></main>;
}
