import type { ReactNode } from 'react';
import { Icon, type IconName } from '../Icon';

export function PickerSymbol({ selected, icon }: { selected: boolean; icon: IconName }) {
  return <span className={selected ? 'picker-symbol picker-checked' : 'picker-symbol'}>
    <Icon name={selected ? 'Check' : icon} />
  </span>;
}

export function PickerHeading({ id, title, count, close, closeLabel, disabled, children }: {
  id: string;
  title: string;
  count?: number | string;
  close: () => void;
  closeLabel: string;
  disabled?: boolean;
  children?: ReactNode;
}) {
  return <header className="picker-heading">
    <h2 id={id}>{title}</h2>
    {count !== undefined && <span className="picker-count">{count}</span>}
    <div className="picker-actions">
      {children && <>{children}<span className="picker-divider" /></>}
      <button type="button" className="quiet" aria-label={closeLabel} disabled={disabled} onClick={close}>
        <Icon name="Close" />
      </button>
    </div>
  </header>;
}
