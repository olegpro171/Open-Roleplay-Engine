import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { InlineNotice } from '../../ui/InlineNotice';
import { api } from '../../platform/api';
import { SettingsAutosave, type SettingsStatus } from './settings-autosave';
import { errorText, t, useLocale } from '../../localization/localization';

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

export function SettingsSaveStatus({ saving, error, retry }: { saving: boolean; error: unknown; retry: () => Promise<void> }) {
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
    const row = feedback?.closest('.settings-row');
    const control = document.activeElement;
    if (!feedback || !row || !control || !row.contains(control)) return;
    const panel = row.closest('.document-panel')?.getBoundingClientRect();
    const rect = control.getBoundingClientRect();
    // Leave the scroll position alone if the user moved away while saving.
    if (panel && rect.bottom > Math.max(0, panel.top) && rect.top < Math.min(window.innerHeight, panel.bottom)) {
      feedback.scrollIntoView({ block: 'nearest' });
    }
  }, [error, showProgress]);
  if (error != null) return <div ref={failure}><InlineNotice title={t('settings.save_failed')} message={errorText(error)}>
    <button type="button" className="secondary" onClick={() => void retry()}>{t('settings.retry')}</button>
  </InlineNotice></div>;
  return showProgress ? <p ref={progress} className="small muted" role="status">{t('settings.save_slow')}</p> : null;
}
