import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, NetworkError } from '../../platform/api';
import { SettingsAutosave, type SettingsStatus } from './settings-autosave';
import { errorText, formatMessage, t, useLocale } from '../../localization/localization';

export function useSettingsAutosave<Settings extends object, Status extends SettingsStatus<Settings>>({
  status, path, parse, committed, body = value => value,
}: {
  status: Status | null; path: string; parse: (value: unknown) => Status;
  committed?: (value: Status) => void; body?: (value: SettingsStatus<Settings>) => unknown;
}) {
  const callback = useRef(committed);
  callback.current = committed;
  const [autosave] = useState(() => new SettingsAutosave<Settings, Status>(status, {
    read: async () => parse(await api<unknown>(path)),
    write: async value => parse(await api<unknown>(path, 'PUT', body(value))),
    // A request and queued edits finish even if Settings is closed in the meantime.
    committed: value => callback.current?.(value),
  }));
  useEffect(() => { if (status) autosave.observe(status); }, [autosave, status]);
  return autosave;
}

export function useSettingsState<Settings extends object, Status extends SettingsStatus<Settings>>(autosave: SettingsAutosave<Settings, Status>) {
  return useSyncExternalStore(autosave.subscribe, autosave.getSnapshot);
}

/** An explicit recovery action may reveal a collapsed setting. Background saves never do. */
export function revealSettingsFailure(group: Element | null) {
  const failure = group?.querySelector<HTMLElement>('.settings-failure');
  if (!failure) return false;
  for (let parent = failure.parentElement; parent && parent !== group; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  failure.querySelector('button')?.focus({ preventScroll: true });
  failure.scrollIntoView({ block: 'center', inline: 'nearest' });
  return true;
}

export function SettingsSaveStatus({ saving, error, retry, group }: { saving: boolean; error: unknown; retry: () => Promise<void>; group?: string }) {
  useLocale();
  const failure = useRef<HTMLDivElement>(null);
  const progress = useRef<HTMLParagraphElement>(null);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!saving) return;
    const timer = window.setTimeout(() => setSlow(true), 1000);
    return () => window.clearTimeout(timer);
  }, [saving]);
  const showProgress = error == null && saving && slow;
  useLayoutEffect(() => {
    const feedback = failure.current ?? progress.current;
    const row = feedback?.closest('.settings-update, .settings-row');
    const control = document.activeElement;
    if (!feedback || !row || !control || !row.contains(control) || feedback.closest('dialog')) return;
    const panel = row.closest('.document-panel')?.getBoundingClientRect();
    const rect = control.getBoundingClientRect();
    // Leave the scroll position alone if the user moved away while saving.
    if (panel && rect.bottom > Math.max(0, panel.top) && rect.top < Math.min(window.innerHeight, panel.bottom)) {
      const end = feedback.getBoundingClientRect().bottom;
      if (end > panel.bottom && end - rect.top <= panel.height) feedback.scrollIntoView({ block: 'nearest' });
    }
  }, [error, showProgress]);
  if (error != null) return <div ref={failure} className="settings-failure" role="alert">
    <span>{group && <strong>{group} — </strong>}{error instanceof NetworkError
      ? t('settings.save_disconnected')
      : t('settings.save_reason', { reason: formatMessage(errorText(error)) })}</span>
    <button type="button" className="quiet text-link" onClick={() => void retry()}>{t('settings.retry')}</button>
  </div>;
  return showProgress ? <p ref={progress} className="settings-saving small muted" role="status">{t('settings.save_slow')}</p> : null;
}
