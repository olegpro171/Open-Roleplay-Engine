import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { datasetEpoch } from './api';
import { Icon } from './Icon';
import { t, useLocale } from './localization';

// Outcomes belong to saved attempts. A collapsed recovery warning belongs to
// the tab observing it (another tab may be online or have different edits).
const recoverySources = ['turn-edit', 'unconfirmed-send', 'draft-review', 'continuation', 'offline', 'draft-sync',
  'draft-storage', 'author-note-save', 'author-note-storage'] as const;
type RecoverySource = typeof recoverySources[number];
type CollapsedWarnings = Partial<Record<RecoverySource, string>>;
type NoticeIdentity =
  | { kind: 'outcome'; id: 'regeneration' | 'preparation' | 'guidance'; occurrence: string; dismissShared?: () => void }
  | { kind: 'warning'; id: RecoverySource; occurrence?: string }
  | { kind: 'progress'; id: 'author-note-delay' | 'awaiting-send' };

export type ComposerNotice = NoticeIdentity & {
  message: string;
  role: 'alert' | 'status';
  tone?: 'error' | 'warning';
  action?: ReactNode;
  detail?: (messageId: string) => ReactNode;
};

function readWarnings(scope: string | null) {
  const saved: CollapsedWarnings = {};
  if (scope) {
    try {
      for (const id of recoverySources) {
        const value = sessionStorage.getItem(scope + id);
        if (value) saved[id] = value;
      }
    } catch { /* Storage is optional. */ }
  }
  return { scope, saved, progress: [] as string[] };
}

function saveWarning(scope: string | null, id: RecoverySource, occurrence: string | null) {
  if (!scope) return;
  try {
    if (occurrence === null) sessionStorage.removeItem(scope + id);
    else sessionStorage.setItem(scope + id, occurrence);
  } catch { /* The current page keeps its in-memory choice. */ }
}

type Outcome = Extract<ComposerNotice, { kind: 'outcome' }>;
type OutcomeId = Pick<Outcome, 'id' | 'occurrence'>;
export type OutcomeReceipts = ReturnType<typeof useAcknowledgedOutcomes>;
function outcomeKey(scope: string, notice: OutcomeId) {
  return `${scope}${notice.id}:${notice.occurrence}`;
}

function useAcknowledgedOutcomes(scope: string | null) {
  // Each attempt has its own receipt. A delayed dismissal in another tab
  // cannot overwrite the acknowledgement of a newer attempt.
  const [acknowledged] = useState(() => new Map<string, boolean>());
  const [, refreshOutcomes] = useState(0);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== null && !acknowledged.has(event.key)) return;
      if (event.storageArea !== localStorage) return;
      if (event.key === null) acknowledged.clear();
      else acknowledged.delete(event.key);
      refreshOutcomes(value => value + 1);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [acknowledged]);

  function has(notice: OutcomeId) {
    if (!scope) return false;
    const key = outcomeKey(scope, notice);
    if (!acknowledged.has(key)) {
      try { acknowledged.set(key, localStorage.getItem(key) === '1'); }
      catch { acknowledged.set(key, false); }
    }
    return acknowledged.get(key) === true;
  }
  function acknowledge(notice: OutcomeId) {
    if (!scope) return;
    const key = outcomeKey(scope, notice);
    try { localStorage.setItem(key, '1'); } catch { /* Keep the acknowledgement in memory. */ }
    acknowledged.set(key, true);
    refreshOutcomes(value => value + 1);
  }
  return { has, acknowledge };
}

export function useComposerNotices(branchId: string | null, notices: ComposerNotice[], resolved: Record<RecoverySource, boolean>) {
  const scope = branchId && `ore-composer-notice:${datasetEpoch()}:${branchId}:`;
  const outcomes = useAcknowledgedOutcomes(scope);
  // Older clients kept guidance update receipts here. Share the matching one
  // when its branch opens or reconnects, including receipts from another tab.
  const legacy = notices.find((notice): notice is Outcome =>
    notice.kind === 'outcome' && Boolean(notice.dismissShared) && outcomes.has(notice));
  const legacyOccurrence = legacy?.occurrence;
  const syncLegacy = useEffectEvent(() => legacy?.dismissShared?.());
  useEffect(() => {
    if (scope && resolved.offline && legacyOccurrence) syncLegacy();
  }, [scope, resolved.offline, legacyOccurrence]);
  const [dismissed, setDismissed] = useState(() => readWarnings(scope));
  if (dismissed.scope !== scope) setDismissed(readWarnings(scope));
  const progress = dismissed.progress.filter(id => notices.some(notice => notice.id === id));
  if (dismissed.scope === scope && progress.length !== dismissed.progress.length) setDismissed({ ...dismissed, progress });

  // An explicitly resolved condition may recur on the same turn. Merely hiding
  // its panel (for example while composing text) does not resolve it.
  useEffect(() => {
    if (dismissed.scope !== scope) return;
    const retired = recoverySources.filter(id => resolved[id] && dismissed.saved[id] !== undefined);
    if (!retired.length) return;
    for (const id of retired) saveWarning(scope, id, null);
    setDismissed(current => {
      if (current !== dismissed) return current;
      const saved = { ...current.saved };
      for (const id of retired) delete saved[id];
      return { ...current, saved };
    });
  }, [dismissed, scope, resolved]);

  function isDismissed(notice: ComposerNotice) {
    if (notice.kind === 'progress') return progress.includes(notice.id);
    if (notice.kind === 'warning') return dismissed.saved[notice.id] === (notice.occurrence ?? notice.id);
    return outcomes.has(notice);
  }
  const hiddenWarnings = notices.filter(notice => notice.kind === 'warning').filter(isDismissed);
  const hidden = hiddenWarnings.map(notice => notice.id);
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
  });

  return {
    stack, trigger, hidden, outcomes,
    visible: notices.filter(notice => !isDismissed(notice)),
    dismiss(notice: ComposerNotice, keyboard: boolean) {
      if (keyboard) nextFocus.current = 'menu';
      if (notice.kind === 'outcome') {
        if (notice.dismissShared) notice.dismissShared();
        else outcomes.acknowledge(notice);
      } else if (notice.kind === 'warning') {
        const occurrence = notice.occurrence ?? notice.id;
        saveWarning(scope, notice.id, occurrence);
        setDismissed({ ...dismissed, saved: { ...dismissed.saved, [notice.id]: occurrence } });
      } else if (notice.kind === 'progress') {
        setDismissed({ ...dismissed, progress: [...progress, notice.id] });
      }
    },
    restore(keyboard: boolean) {
      if (keyboard && hidden[0]) nextFocus.current = { noticeId: hidden[0] };
      const saved = { ...dismissed.saved };
      for (const notice of hiddenWarnings) {
        saveWarning(scope, notice.id, null);
        delete saved[notice.id];
      }
      setDismissed({ ...dismissed, saved });
    },
  };
}

export function ComposerNoticePanel({ notice, dismiss }: {
  notice: ComposerNotice; dismiss: (notice: ComposerNotice, keyboard: boolean) => void;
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
      }} onClick={event => dismiss(notice, event.detail === 0)}><Icon name="Close" /></button>
    {notice.detail && <div className="composer-notice-detail">{notice.detail(messageId)}</div>}
  </div>;
}
