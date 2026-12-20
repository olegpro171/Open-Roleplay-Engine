import type { ComponentProps, ReactNode } from 'react';
import { Icon } from './Icon';
import { formatMessage, t, useLocale, type MessageText } from '../localization/localization';

type NoticeProps = {
  title?: string;
  message?: MessageText | null;
  messageId?: string;
  role?: 'alert' | 'status';
  tone?: 'warning' | 'error' | 'neutral';
  dismissButton?: ReactNode;
  detail?: ReactNode;
  children?: ReactNode;
};

export function InlineNotice({ title, message, messageId, role = 'alert', tone = 'warning', dismissButton, detail, children }: NoticeProps) {
  useLocale();
  const content = <>
    {message && <p id={messageId}>{formatMessage(message)}</p>}
    {children && <div className="notice-action">{children}</div>}
  </>;
  return <div className="inline-notice" data-tone={tone} role={role}>
    {title && <strong className="notice-title">{tone !== 'neutral' && <Icon name="ErrorOutline" />}{title}</strong>}
    {tone === 'neutral' && !title && children ? <div className="notice-status-line">{content}</div> : content}
    {dismissButton}
    {detail && <div className="notice-detail">{detail}</div>}
  </div>;
}

export function NoticeDismiss(props: ComponentProps<'button'>) {
  useLocale();
  const label = t('app.dismiss');
  return <button {...props} type="button" className="quiet notice-dismiss" aria-label={label} title={label}><Icon name="Close" /></button>;
}

export function ReadFailure({ message, retry, label }: { message: MessageText; retry: () => void; label?: string }) {
  useLocale();
  return <InlineNotice message={message}>
    <button type="button" className="secondary" onClick={retry}>{label ?? t('app.retry_loading')}</button>
  </InlineNotice>;
}
