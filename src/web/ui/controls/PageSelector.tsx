import { t, useLocale } from '../../localization/localization';
import { NumberSelector } from './NumberSelector';

export function PageSelector({ page, total, groupLabel, pageLabel, selectionIdentity, choose }: {
  page: number; total: number; groupLabel: string; pageLabel: string; selectionIdentity: string;
  choose: (page: number) => void | Promise<void>;
}) {
  useLocale();
  return <div className="page-selector">
    <NumberSelector number={page} total={total} locked={false} selectionIdentity={selectionIdentity} choose={choose}
      labels={{ group: groupLabel, number: pageLabel, total: t('inspector.total_pages', { total }),
        previous: t('lorebook_editor.previous_page'), next: t('lorebook_editor.next_page'), jump: t('inspector.page_jump', { total }) }} />
    <span className="sr-only" role="status">{t('lorebook_editor.page_of', { value: page, value2: total })}</span>
  </div>;
}
