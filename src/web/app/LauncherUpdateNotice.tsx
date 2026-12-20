import { useState } from 'react';
import type { LauncherUpdate } from '../../shared/launcher-update';
import { InlineNotice, NoticeDismiss } from '../ui/InlineNotice';
import { t, useLocale } from '../localization/localization';

const dismissalKey = 'ore-launcher-update-dismissed';

export function LauncherUpdateNotice({ update }: { update: LauncherUpdate | null }) {
  useLocale();
  const [dismissed, setDismissed] = useState(() => {
    try { return sessionStorage.getItem(dismissalKey); }
    catch { return null; }
  });
  if (!update?.phase) return null;
  const occurrence = `${update.launchId}:${update.phase}`;
  if (occurrence === dismissed) return null;

  function dismiss() {
    setDismissed(occurrence);
    try { sessionStorage.setItem(dismissalKey, occurrence); }
    catch { /* The open tab still remembers the dismissal. */ }
  }
  const ready = update.phase === 'ready';
  return <div className="launcher-update-notice">
    <InlineNotice role="status" tone="neutral" title={ready ? t('launcher_update.ready') : undefined}
      message={t(ready ? 'launcher_update.restart' : 'launcher_update.preparing')}
      dismissButton={<NoticeDismiss onClick={dismiss} />} />
  </div>;
}
