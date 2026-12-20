import type { TokenUsage } from '../../../../shared/contracts';
import { locale, t, useLocale } from '../../../localization/localization';

export function TurnUsage({ usage, title }: { usage: TokenUsage | null; title: string }) {
  useLocale();
  const counts = usage && {
    value: usage.inputTokens.toLocaleString(locale()),
    value2: usage.outputTokens.toLocaleString(locale()),
  };
  const label = !counts ? t('app.usage_unavailable')
    : usage.cachedInputTokens === undefined ? t('app.in_out', counts)
    : t('app.in_cached_out', { ...counts, cached: usage.cachedInputTokens.toLocaleString(locale()) });
  return <span className="turn-usage" title={title}>{label}</span>;
}
