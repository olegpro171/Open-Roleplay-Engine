import { LorePagination, lorePageSize as pageSize } from './LorePagination';
import { formatMessage, t, useLocale } from '../../localization/localization';
import { WarningDetails } from '../../ui/dialogs/WarningDialog';
import { useState } from 'react';
import type { LoreDiagnostic } from '../../../shared/lorebook';

export function LoreDiagnostics({ diagnostics }: { diagnostics: LoreDiagnostic[] }) {
  useLocale();
  const [page, setPage] = useState(0);
  const last = Math.max(0, Math.ceil(diagnostics.length / pageSize) - 1);
  const shown = Math.min(page, last);
  if (diagnostics.length === 0) return null;
  const label = t("lorebook_editor.compatibility_notices", { length: diagnostics.length });
  return <WarningDetails label={label} title={label}>
    {diagnostics.some(item => !item.code.startsWith('default_') && item.code !== 'invalid_card_instruction' && item.code !== 'duplicate_card_metadata') &&
      <p>{t("lorebook_editor.unsupported_behavior_is_preserved_for_export_and")}</p>}
    <ul className="warning-messages">{diagnostics.slice(shown * pageSize, (shown + 1) * pageSize).map((item, index) => (
      <li key={index}>{formatMessage(item.localized ?? item.message)}{item.field && <small> ({item.field})</small>}</li>
    ))}</ul>
    {last > 0 && <LorePagination page={shown} last={last} change={setPage} />}
  </WarningDetails>;
}
