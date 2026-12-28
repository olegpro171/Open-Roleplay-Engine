import { useRef, useState } from 'react';
import { ownerPasswordMaxLength } from '../../../shared/contracts';
import { lanStatusSchema, type LanSettings, type LanStatus } from '../../../shared/lan';
import { errorText, message, t, useLocale, useTextState } from '../../localization/localization';
import { api } from '../../platform/api';
import { OwnerPasswordField } from '../../ui/controls/OwnerPasswordField';
import type { SettingsAutosave } from '../../workspace/sync/settings-autosave';

export function OwnerPassword({ status, lan, offline }: {
  status: LanStatus; lan: SettingsAutosave<LanSettings, LanStatus>; offline: boolean;
}) {
  useLocale();
  const [revision, setRevision] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useTextState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const action = useRef<HTMLButtonElement>(null);

  function close() {
    setRevision(null);
    setPassword('');
    setConfirmation('');
    setError('');
    requestAnimationFrame(() => action.current?.focus());
  }

  async function save() {
    if (busy || offline || !revision) return;
    if (password !== confirmation) { setError(message('access.mismatch')); return; }
    setBusy(true);
    setError('');
    try {
      const updated = lanStatusSchema.parse(await api('/application/password', 'PUT', { password, passwordRevision: revision }));
      lan.observe(updated);
      setSaved(updated.passwordRevision);
      close();
    } catch (error) {
      setError(errorText(error, message('access.failed')));
      await lan.refresh();
    } finally { setBusy(false); }
  }

  return <section className="settings-section settings-session" aria-labelledby="password-heading">
    <h3 id="password-heading">{t('app.owner_password')}</h3>
    <p>{t(status.passwordSet ? 'access.password_set' : 'access.password_help')}</p>
    {revision ? <form className="owner-password-form" onSubmit={event => { event.preventDefault(); void save(); }}>
      <OwnerPasswordField creating value={password} onChange={setPassword} disabled={busy} />
      <label>{t('access.confirm')}
        <input type="password" autoComplete="new-password" required maxLength={ownerPasswordMaxLength}
          value={confirmation} onChange={event => setConfirmation(event.target.value)} disabled={busy} />
      </label>
      {status.passwordSet && <p className="small">{t('access.password_warning')}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="owner-password-actions">
        <button disabled={offline || busy}>{t(busy ? 'settings.save_slow' : 'access.save')}</button>
        <button className="secondary" type="button" disabled={busy} onClick={close}>{t('character_import.cancel')}</button>
      </div>
    </form> : <>
      <button ref={action} type="button" className="secondary" disabled={offline}
        onClick={() => { setSaved(null); setRevision(status.passwordRevision); }}>
        {t(status.passwordSet ? 'access.change' : 'access.create')}
      </button>
      {saved === status.passwordRevision && <p role="status">{t('access.saved')}</p>}
    </>}
  </section>;
}
