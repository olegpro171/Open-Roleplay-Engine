import type { ReactNode } from 'react';

/** Keep dismissal before the committing action, including when labels need two rows. */
export function DialogActions({ cancel, children, className = '' }: {
  cancel: ReactNode; children?: ReactNode; className?: string;
}) {
  return <div className={`actions dialog-actions ${className}`}>
    {cancel}
    {children}
  </div>;
}
