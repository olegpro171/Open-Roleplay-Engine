import { useState } from 'react';
import { BrandMark } from './BrandMark';
import { useTextState, errorText, t, message as msg, useLocale } from '../localization/localization';
import { OwnerPasswordField } from '../ui/controls/OwnerPasswordField';
import { api } from '../platform/api';

export function Login({ onLogin }: { onLogin: () => Promise<void> }) {
  useLocale();
  const [password, setPassword] = useState('');
  const [error, setError] = useTextState('');
  const [busy, setBusy] = useState(false);
  return <main className="login"><div className="login-card"><BrandMark /><h1>{t('app.welcome_back')}</h1>
    <form onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      setBusy(true);
      setError('');
      try { await api('/login', 'POST', { password }); setPassword(''); await onLogin(); }
      catch (error) { setError(errorText(error, msg('app.could_not_sign_in'))); }
      finally { setBusy(false); }
    }}>
      <OwnerPasswordField value={password} onChange={setPassword} disabled={busy} />
      {error && <p role="alert">{error}</p>}
      <button disabled={busy}>{busy ? t('app.opening') : t('app.sign_in')}</button>
    </form>
  </div></main>;
}
