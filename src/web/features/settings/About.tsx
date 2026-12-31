import { ReadFailure } from '../../ui/InlineNotice';
import { useWorkspaceReads } from '../../workspace/sync/retained-reads';
import { useRetainedRead } from '../../workspace/sync/useRetainedRead';
import { t, useLocale } from '../../localization/localization';
import { buildInfoSchema } from '../../../shared/build-info';
import { api } from '../../platform/api';

export function About({ serverConnection }: { serverConnection: number }) {
  useLocale();
  const cache = useWorkspaceReads().about;
  const read = useRetainedRead(cache, String(serverConnection), async signal =>
    buildInfoSchema.parse(await api<unknown>('/about', 'GET', undefined, signal)), { fallback: 'about.build_information_could_not_be_loaded' });
  const info = read.value;
  return <section className="settings-section settings-about" aria-labelledby="about-heading">
    <h2 id="about-heading" tabIndex={-1}>{t("about.about_ore")}</h2>
    {read.error ? <ReadFailure message={read.error} retry={read.retry} label={t('about.retry_build_information')} />
      : !info ? <p role="status">{t("about.loading_build_information")}</p> : <dl className="about-version">
        <dt>{t("about.commit")}</dt><dd><code>{info.commit ?? t("about.unavailable_source_without_git_metadata")}</code></dd>
        <dt>{t("about.database_schema")}</dt><dd>{info.schema}</dd>
        <dt>{t("about.node_runtime")}</dt><dd>{info.node}</dd>
        <dt>{t("about.platform")}</dt><dd>{info.platform} / {info.arch}</dd>
      </dl>}
  </section>;
}
