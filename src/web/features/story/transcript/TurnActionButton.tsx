import { useLocale } from '../../../localization/localization';
import { Icon } from '../../../ui/Icon';
import type { ButtonHTMLAttributes } from 'react';

const actionIcons = {
  input: 'EditInput',
  response: 'EditResponse',
  regenerate: 'Refresh',
  cancel: 'Stop',
  dismiss: 'Close',
  edit: 'Edit',
  pin: 'BookmarkOutline',
  unpin: 'Bookmark',
} as const;

type TurnAction = keyof typeof actionIcons | 'send';

export function TurnActionButton({ action, label, ...props }: {
  action: TurnAction; label: string;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'children'>) {
  useLocale();
  return <button {...props} type="button" className={`quiet turn-action turn-action-${action}`} aria-label={label} title={label}>
    {action === 'send' ? <span className="send-icon" aria-hidden="true" /> : <Icon name={actionIcons[action]} />}
    <span className="turn-action-label">{label}</span>
  </button>;
}
