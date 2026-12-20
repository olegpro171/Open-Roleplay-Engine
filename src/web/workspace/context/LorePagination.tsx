import { Icon } from '../../ui/Icon';
import { t, useLocale } from '../../localization/localization';

export const lorePageSize = 50;

export function LorePagination({ page, last, change }: { page: number; last: number; change: (page: number) => void }) {
  useLocale();
  return <div className="tag-pagination lore-pagination">
    <button type="button" className="quiet" aria-label={t('lorebook_editor.previous_page')} title={t('lorebook_editor.previous_page')}
      disabled={page === 0} onClick={() => change(page - 1)}><Icon name="ArrowShortBack" /></button>
    <span>{t('lorebook_editor.page_of', { value: page + 1, value2: last + 1 })}</span>
    <button type="button" className="quiet" aria-label={t('lorebook_editor.next_page')} title={t('lorebook_editor.next_page')}
      disabled={page === last} onClick={() => change(page + 1)}><Icon name="ArrowShortForward" /></button>
  </div>;
}
