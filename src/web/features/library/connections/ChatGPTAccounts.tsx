import { useCallback, useEffect, useEffectEvent, useState } from 'react';
import type { ChatGPTAccounts, ChatGPTStart } from '../../../../shared/chatgpt';
import { api } from '../../../platform/api';
import { Dropdown } from '../../../ui/controls/Controls';
import { InlineNotice, ReadFailure } from '../../../ui/InlineNotice';
import { errorText, message, t, useLocale, useTextState } from '../../../localization/localization';

export function useChatGPTAccounts(enabled: boolean, accountId: string | undefined, select: (id: string) => void) {
  const [accounts, setAccounts] = useState<ChatGPTAccounts['accounts']>();
  const [attempt, setAttempt] = useState<ChatGPTStart>();
  const [submitting, setSubmitting] = useState(false);
  const [commandError, setCommandError] = useTextState('');
  const [readError, setReadError] = useTextState('');
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(previous => previous + 1), []);

  const receive = useEffectEvent((result: ChatGPTAccounts) => {
    setAccounts(result.accounts);
    if (attempt) {
      // Another tab can replace the attempt. Never bind this Connection to its account.
      if (attempt.attemptId === result.attemptId && result.state === 'pending') return;
      setAttempt(undefined);
      if (attempt.attemptId === result.attemptId && result.state === 'complete' && result.accountId
        && result.accounts.some(account => account.id === result.accountId && account.signedIn)) {
        select(result.accountId);
      } else setCommandError(message('chatgpt.auth_failed'));
    } else if (!accounts && !accountId && result.accounts.length === 1) {
      select(result.accounts[0].id);
    }
  });
  useEffect(() => {
    if (!enabled) {
      setAccounts(undefined);
      setAttempt(undefined);
      setCommandError('');
      return;
    }
    if (submitting) return;
    const controller = new AbortController();
    let timer: number | undefined;
    setReadError('');
    async function read() {
      try {
        const result = await api<ChatGPTAccounts>('/chatgpt/accounts', 'GET', undefined, controller.signal);
        if (controller.signal.aborted) return;
        receive(result);
        if (attempt && attempt.attemptId === result.attemptId && result.state === 'pending') {
          timer = window.setTimeout(read, 900);
        }
      } catch (failure) {
        if (!controller.signal.aborted) setReadError(errorText(failure, message('chatgpt_ui.load_failed')));
      }
    }
    void read();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [enabled, attempt, submitting, revision]);

  const selected = accounts?.find(account => account.id === accountId);
  async function command(action: 'start' | 'cancel' | 'sign-out', id?: string) {
    if (submitting) return;
    setSubmitting(true);
    setCommandError('');
    // Open during the click event. A link remains available if popups are blocked.
    const popup = action === 'start' ? window.open('about:blank', '_blank') : null;
    if (popup) popup.opener = null;
    try {
      if (action === 'start') {
        const started = await api<ChatGPTStart>('/chatgpt/start', 'POST', { accountId: id });
        setAttempt(started);
        if (popup && !popup.closed) popup.location.replace(started.url);
      } else {
        await api('/chatgpt/' + action, 'POST', action === 'cancel' ? { attemptId: attempt?.attemptId } : { accountId: id });
        if (action === 'sign-out') setAccounts(undefined);
        setAttempt(undefined);
      }
    } catch (failure) {
      popup?.close();
      setCommandError(errorText(failure, message('chatgpt.auth_failed')));
    } finally {
      setSubmitting(false);
      // Reload after sign-out even when remote revocation could not be confirmed.
      refresh();
    }
  }
  return { accounts, selected, submitting, attempt, readError, commandError, refresh, command,
    select: (id: string) => { setCommandError(''); select(id); } };
}

export function ChatGPTAccountFields({ state }: { state: ReturnType<typeof useChatGPTAccounts> }) {
  useLocale();
  const { accounts, selected, submitting, attempt, readError, commandError, refresh, command, select } = state;
  if (readError) return <ReadFailure message={readError} retry={refresh} />;
  if (!accounts) return <p className="small muted" role="status">{t('chatgpt_ui.loading')}</p>;
  return <div className="chatgpt-accounts">
    {accounts.length > 0 && <label>{t('chatgpt_ui.account')}
      <Dropdown aria-label={t('chatgpt_ui.account')} disabled={submitting || !!attempt}
        value={selected?.id ?? ''} onChange={select} options={accounts.map(account => ({
          value: account.id, label: account.signedIn ? account.label : t('chatgpt_ui.signed_out', { label: account.label }),
        }))} />
    </label>}
    {commandError && <InlineNotice message={commandError} />}
    {attempt ? <div className="actions" role="status">
      <a href={attempt.url} target="_blank" rel="noreferrer">{t('chatgpt_ui.finish')}</a>
      <button type="button" className="quiet" disabled={submitting} onClick={() => void command('cancel')}>
        {t('chatgpt_ui.cancel')}
      </button>
    </div> : <>
      {accounts.length === 0 && <span className="small muted">{t('chatgpt_ui.usage_notice')}</span>}
      <div className="actions">
        {selected?.signedIn ? <>
          <span className="small muted">{t('chatgpt_ui.plan')}</span>
          <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">{t('chatgpt_ui.manage')}</a>
          <button type="button" className="quiet" disabled={submitting} onClick={() => void command('sign-out', selected.id)}>
            {t('chatgpt_ui.sign_out')}
          </button>
        </> : <button type="button" disabled={submitting} onClick={() => void command('start', selected?.id)}>
          {t('chatgpt_ui.continue')}
        </button>}
        {selected && <button type="button" className="quiet" disabled={submitting} onClick={() => void command('start')}>
          {t('chatgpt_ui.add')}
        </button>}
      </div>
    </>}
  </div>;
}
