import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { openModal } from './dialog-focus';
import { Icon } from '../Icon';
import { formatMessage, t, useLocale, type MessageText } from '../../localization/localization';
import { ModalDialog } from './ModalDialog';
import { DialogActions } from './DialogActions';

type WarningContent = {
  title?: string;
  message?: MessageText;
  children?: ReactNode | ((close: () => void) => ReactNode);
  actions?: (close: () => void) => ReactNode;
};
type WarningDetailsProps = WarningContent & { label?: string; quiet?: boolean; triggerRef?: RefObject<HTMLButtonElement | null> };

export function WarningDialog({ title, message, children, actions, close, returnFocus }: WarningContent & {
  close: () => void;
  returnFocus?: HTMLElement | null;
}) {
  useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const messageId = useId();
  useLayoutEffect(() => openModal(dialog.current, returnFocus), []);
  return createPortal(<ModalDialog ref={dialog} className="confirmation-dialog warning-dialog" aria-labelledby={titleId}
    aria-describedby={message ? messageId : undefined} onDismiss={close}>
    <h2 id={titleId} className="dialog-notice-title"><Icon name="ErrorOutline" />{title ?? t('warning.title')}</h2>
    <div className="warning-dialog-body">
      {message && <p id={messageId} role="alert">{formatMessage(message)}</p>}
      {typeof children === 'function' ? children(close) : children}
    </div>
    <DialogActions cancel={<button type="button" className="secondary" onClick={close}>{t('app.dismiss')}</button>}>
      {actions?.(close)}
    </DialogActions>
  </ModalDialog>, document.body);
}

const WarningTarget = createContext<HTMLDivElement | null>(null);

/** Reserve space in the workspace for recovery actions, including those owned by nested editors. */
export function WarningRecovery({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  return <WarningTarget.Provider value={target}>
    <div className="warning-recovery" ref={setTarget} />
    {children}
  </WarningTarget.Provider>;
}

export function WarningActions({ children }: { children: ReactNode }) {
  const target = useContext(WarningTarget);
  return target ? createPortal(children, target) : null;
}

/** Mount for one occurrence. A dismissed, unresolved command keeps its recovery action available. */
export function ConditionWarning({ recovery, deferred, reopenLabel, ...content }: WarningContent & {
  deferred?: boolean;
  reopenLabel?: string;
  recovery?: { label: string; run: () => void };
}) {
  const [dismissed, setDismissed] = useState(false);
  if (deferred) return null;
  const action = recovery && <button type="button" className="secondary" onClick={recovery.run}>{recovery.label}</button>;
  if (dismissed) return <WarningActions>{reopenLabel
    ? <button type="button" className="secondary" aria-haspopup="dialog" onClick={() => setDismissed(false)}>{reopenLabel}</button>
    : action}</WarningActions>;
  return <WarningDialog {...content} actions={recovery ? () => action : content.actions} close={() => setDismissed(true)} />;
}

/** Keep warnings for ongoing conditions available while the user works. */
export function WarningDetails({ label, quiet, triggerRef, ...content }: WarningDetailsProps) {
  useLocale();
  const [open, setOpen] = useState(false);
  const localTrigger = useRef<HTMLButtonElement>(null);
  const trigger = triggerRef ?? localTrigger;
  return <div className="warning-details">
    <button type="button" ref={trigger} className={quiet ? 'quiet' : 'secondary'} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Icon name="ErrorOutline" />
      {label ?? t('warning.review')}
    </button>
    {open && <WarningDialog {...content} returnFocus={trigger.current} close={() => setOpen(false)} />}
  </div>;
}

export function WarningMessages({ messages, ...details }: Pick<WarningDetailsProps, 'actions' | 'label' | 'quiet' | 'title'> & { messages: MessageText[] }) {
  useLocale();
  if (messages.length === 0) return null;
  if (messages.length === 1) return <WarningDetails {...details} message={messages[0]} />;
  return <WarningDetails {...details}>
    <ul className="warning-messages">{messages.map((message, index) => <li key={index}>{formatMessage(message)}</li>)}</ul>
  </WarningDetails>;
}
