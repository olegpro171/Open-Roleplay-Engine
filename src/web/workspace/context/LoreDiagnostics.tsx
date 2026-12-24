import { LorePagination, lorePageSize as pageSize } from './LorePagination';
import { formatMessage, t, useLocale } from '../../localization/localization';
import { WarningDetails } from '../../ui/dialogs/WarningDialog';
import { useState } from 'react';
import type { LoreDiagnostic } from '../../../shared/lorebook';

const important = [
  'unsupported_position', 'string_position', 'invalid_history', 'invalid_controls', 'invalid_card_field',
  'numeric_zero', 'position_conflict', 'regex_activation', 'duplicate_card_metadata', 'ignored_root_character_book', 'external_world',
];

function ImportHighlights({ diagnostics }: { diagnostics: LoreDiagnostic[] }) {
  const highlights = important.flatMap(code => {
    const item = diagnostics.find(d => d.code === code);
    return item ? [item] : [];
  }).slice(0, 3);
  const simplified = diagnostics.some(item => ['simplified_activation', 'unsupported_selective_logic', 'invalid_scan_depth'].includes(item.code));
  if (!highlights.length && !simplified) return null;
  return <div className="small" role="status">
    {highlights.map(item => <p key={item.code}>{formatMessage(item.localized ?? item.message)}</p>)}
    {simplified && <p>{t('exchange.simplified')}</p>}
  </div>;
}

export function LoreDiagnostics({ diagnostics, importing = false }: { diagnostics: LoreDiagnostic[]; importing?: boolean }) {
  useLocale();
  const [page, setPage] = useState(0);
  const last = Math.max(0, Math.ceil(diagnostics.length / pageSize) - 1);
  const shown = Math.min(page, last);
  if (diagnostics.length === 0) return null;
  const label = t("lorebook_editor.compatibility_notices", { length: diagnostics.length });
  return <>
    {importing && <ImportHighlights diagnostics={diagnostics} />}
    <WarningDetails label={label} title={label}>
      {importing && <p>{t('lorebook_editor.archivedImport')}</p>}
      <ul className="warning-messages">{diagnostics.slice(shown * pageSize, (shown + 1) * pageSize).map((item, index) => (
        <li key={index}>{formatMessage(item.localized ?? item.message)}{item.field && !item.localized?.params?.field && <small> ({item.field})</small>}</li>
      ))}</ul>
      {last > 0 && <LorePagination page={shown} last={last} change={setPage} />}
    </WarningDetails>
  </>;
}
