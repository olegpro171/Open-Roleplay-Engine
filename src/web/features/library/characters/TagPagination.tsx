import { t, useLocale } from '../../../localization/localization';
import { Icon } from '../../../ui/Icon';

export function TagPagination({ shown, last, disabled = false, change }: { shown: number; last: number; disabled?: boolean; change: (page: number) => void }) {
  useLocale();
  if (!last) return null;
  return <div className="tag-pagination">
    <button type="button" className="quiet" aria-label={t("tags.previous_tags")} title={t("tags.previous_tags")} disabled={disabled || shown === 0} onClick={() => change(shown - 1)}><Icon name="ArrowShortBack" /></button>
    <span>{shown + 1} / {last + 1}</span>
    <button type="button" className="quiet" aria-label={t("tags.next_tags")} title={t("tags.next_tags")} disabled={disabled || shown === last} onClick={() => change(shown + 1)}><Icon name="ArrowShortForward" /></button>
  </div>;
}
