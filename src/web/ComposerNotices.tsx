import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';
import { t, useLocale } from './localization';

export type ComposerNotice = {
  id: string;
  message: string;
  role: 'alert' | 'status';
  keepAvailable: boolean;
  tone?: 'error' | 'warning';
  action?: ReactNode;
  detail?: (messageId: string) => ReactNode;
};

export function useComposerNotices(branchId: string | null, notices: ComposerNotice[]) {
  const [dismissed, setDismissed] = useState<{ branchId: string | null; ids: string[] }>({ branchId, ids: [] });
  const dismissedIds = branchId === dismissed.branchId ? dismissed.ids.filter(id => notices.some(notice => notice.id === id)) : [];
  // Retire a dismissal when its notice resolves or the selected branch changes.
  if (dismissedIds.length !== dismissed.ids.length) setDismissed({ branchId, ids: dismissedIds });
  const hidden = notices.filter(notice => notice.keepAvailable && dismissedIds.includes(notice.id)).map(notice => notice.id);

  const stack = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const nextFocus = useRef<'menu' | { noticeId: string } | null>(null);
  useLayoutEffect(() => {
    const target = nextFocus.current;
    nextFocus.current = null;
    if (target === 'menu') {
      const button = trigger.current;
      (button?.disabled ? document.getElementById('turn-input') : button)?.focus({ preventScroll: true });
    }
    else if (target) stack.current?.querySelector<HTMLButtonElement>(`[data-notice-id="${CSS.escape(target.noticeId)}"]`)?.focus();
  }, [dismissed]);

  return {
    stack, trigger, hidden,
    visible: notices.filter(notice => !dismissedIds.includes(notice.id)),
    dismiss(id: string, keyboard: boolean) {
      if (keyboard) nextFocus.current = 'menu';
      setDismissed({ branchId, ids: [...dismissedIds, id] });
    },
    restore(keyboard: boolean) {
      if (keyboard && hidden[0]) nextFocus.current = { noticeId: hidden[0] };
      setDismissed({ branchId, ids: dismissedIds.filter(id => !hidden.includes(id)) });
    },
  };
}

export function ComposerNoticePanel({ notice, dismiss }: {
  notice: ComposerNotice; dismiss: (id: string, keyboard: boolean) => void;
}) {
  useLocale();
  const messageId = useId();
  const label = t('app.dismiss');
  const surface = notice.tone === 'warning' ? 'error-banner author-note-save-delay' : notice.tone === 'error' ? 'error-banner' : 'recovery';
  return <div className={`composer-notice ${surface}`} role={notice.role}>
    <div className="composer-notice-body"><p id={messageId}>{notice.message}</p>{notice.action}</div>
    <button type="button" className="quiet composer-notice-dismiss" aria-label={label} aria-describedby={messageId} title={label}
      data-notice-id={notice.id}
      onMouseDown={event => {
        if (event.button === 0 && document.activeElement?.id === 'turn-input') event.preventDefault();
      }} onClick={event => dismiss(notice.id, event.detail === 0)}><Icon name="Close" /></button>
    {notice.detail && <div className="composer-notice-detail">{notice.detail(messageId)}</div>}
  </div>;
}
