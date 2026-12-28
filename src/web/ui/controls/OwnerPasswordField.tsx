import { useId, useState } from 'react';
import { ownerPasswordMaxLength, ownerPasswordMinLength } from '../../../shared/contracts';
import { t, useLocale } from '../../localization/localization';
import { Icon } from '../Icon';

export function OwnerPasswordField({ value, onChange, creating = false, disabled }: {
  value: string; onChange: (value: string) => void; creating?: boolean; disabled?: boolean;
}) {
  useLocale();
  const [visible, setVisible] = useState(false);
  const id = useId();
  const hint = useId();
  const toggle = t(visible ? 'app.hide_password' : 'app.show_password');
  return <>
    <div className="owner-password-label">
      <label htmlFor={id}>{t(creating ? 'access.new_password' : 'app.owner_password')}</label>
      {creating && <small id={hint} className="muted">{t('app.owner_password_minimum', { minimum: ownerPasswordMinLength })}</small>}
    </div>
    <div className="password-input-row">
      <input id={id} type={visible ? 'text' : 'password'} required disabled={disabled} autoFocus={creating}
        aria-describedby={creating ? hint : undefined} minLength={ownerPasswordMinLength} maxLength={ownerPasswordMaxLength}
        autoComplete={creating ? 'new-password' : 'current-password'} value={value} onChange={event => onChange(event.target.value)} />
      <button type="button" className="secondary" disabled={disabled} aria-label={toggle} title={toggle} onClick={() => setVisible(!visible)}>
        <Icon name={visible ? 'EyeOffOutline' : 'EyeOutline'} />
      </button>
    </div>
  </>;
}
