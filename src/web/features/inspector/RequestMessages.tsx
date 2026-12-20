import { requestMessages } from '../../../shared/chatgpt';
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { RequestPreview } from '../../../shared/contracts';
import { CopyText, promptText } from '../../ui/CopyText';
import { Dropdown } from '../../ui/controls/Controls';
import { PageSelector } from '../../ui/controls/PageSelector';
import { LibrarySearchField } from '../../ui/controls/LibrarySearchField';
import { locale, t, useLocale } from '../../localization/localization';
import { stateLabel } from '../../localization/localization-labels';
import { PromptMessage, promptMessageLabel } from '../../workspace/context/PromptPeek';

const pageSize = 20;

export function RequestMessages({ request, visible, scrollPanel }: {
  request: RequestPreview; visible: boolean; scrollPanel: RefObject<HTMLElement | null>;
}) {
  useLocale();
  const language = locale();
  const [query, setQuery] = useState('');
  const [role, setRole] = useState('');
  const [page, setPage] = useState(1);
  const keepBottom = useRef(false);
  function choosePage(target: number) {
    const panel = scrollPanel.current;
    keepBottom.current = !!panel && panel.scrollHeight - panel.clientHeight - panel.scrollTop <= 1;
    setPage(target);
  }
  useLayoutEffect(() => {
    const panel = scrollPanel.current;
    if (keepBottom.current && panel) panel.scrollTop = panel.scrollHeight;
    keepBottom.current = false;
  }, [page, scrollPanel]);
  const needle = query.trim().toLocaleLowerCase(language);
  const roles = [request.chatgptAccountId ? 'developer' : 'system', 'user', 'assistant'] as const;
  const messages = useMemo(() => requestMessages(request), [request]);
  const entries = useMemo(() => new Map(request.layout?.map(entry => [entry.messageIndex, entry])), [request.layout]);
  const matches = useMemo(() => {
    const results: { index: number; offset: number }[] = [];
    if (!visible) return results;
    messages.forEach((value, index) => {
      if (role && value.role !== role) return;
      const offset = needle ? value.content.toLocaleLowerCase(language).indexOf(needle) : 0;
      if (offset >= 0 || promptMessageLabel(entries.get(index)).toLocaleLowerCase(language).includes(needle)) {
        results.push({ index, offset: Math.max(0, offset) });
      }
    });
    return results;
  }, [messages, entries, role, needle, language, visible]);
  const totalPages = Math.max(1, Math.ceil(matches.length / pageSize));
  const current = Math.min(page, totalPages);
  const start = (current - 1) * pageSize;
  const filtered = Boolean(needle || role);
  if (!visible) return null;
  return <>
    <div className="inspector-section-heading">
      <h2>{t('prompt_peek.assembled_prompt')}</h2>
      <CopyText text={() => promptText(messages)} label={t('prompt_peek.copy_prompt')} manualLabel={t('prompt_peek.copy_prompt_manually')} />
    </div>
    <div className="inspector-filters">
      <LibrarySearchField label={t('inspector.search')} value={query} change={value => { setQuery(value); setPage(1); }} />
      <Dropdown aria-label={t('author_note.role')} value={role} onChange={value => { setRole(value); setPage(1); }}
        options={[{ value: '', label: t('inspector.all_roles') }, ...roles.map(value => ({ value, label: stateLabel(value) }))]} />
      {filtered && <button type="button" className="quiet" onClick={() => { setRole(''); setQuery(''); setPage(1); }}>{t('libraries.clear_filters')}</button>}
    </div>
    {matches.length === 0 ? <p className="inspector-empty" role="status">{t(filtered ? 'inspector.no_matches' : 'inspector.no_messages')}</p>
      : <div className="inspector-messages">{matches.slice(start, start + pageSize).map(({ index, offset }) => {
        const value = messages[index];
        const from = Math.max(0, offset - 32);
        const excerpt = (from ? '…' : '') + value.content.slice(from, from + 180).replace(/\s+/gu, ' ').trim()
          + (value.content.length > from + 180 ? '…' : '');
        const part = entries.get(index);
        return <PromptMessage key={index} value={value} index={index} part={part}
          tokens={part?.tokens ?? request.messageTokens?.[index]} excerpt={excerpt} />;
      })}</div>}
    {matches.length > 0 && <div className="inspector-results">
      <span className="small muted" role="status">{t('inspector.range', {
        first: start + 1, last: Math.min(start + pageSize, matches.length), total: matches.length,
      })}</span>
      {totalPages > 1 && <PageSelector page={current} total={totalPages} groupLabel={t('prompt_peek.assembled_prompt')} pageLabel={t('inspector.message_page')}
        selectionIdentity={JSON.stringify([role, needle])} choose={choosePage} />}
    </div>}
  </>;
}
