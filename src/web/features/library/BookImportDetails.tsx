import type { LoreImportSummary } from '../../../shared/lorebook';
import { locale, t, useLocale } from '../../localization/localization';

export function BookImportDetails({ book, filename }: { book: LoreImportSummary; filename?: string }) {
  useLocale();
  return <>
    <p>{filename ?? t('character_import.linkedBook', { name: book.name })}</p>
    <p className="small">{t('lorebook_editor.bookFormat', { format: book.format, entries: book.entries, enabled: book.enabled })}</p>
    <p className="small">{t('lorebook_editor.scan_depth_messages_lore_cap_tokens_recursion', { scanDepth: book.scanDepth,
      value: book.tokenBudget.toLocaleString(locale()), value2: book.recursiveScanning ? t('interface.on') : t('interface.off') })}</p>
  </>;
}
