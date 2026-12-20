import { connectionFromDraft } from './connection-form';
import { requestWireBody } from '../../../../shared/chatgpt';
import { InlineNotice } from '../../../ui/InlineNotice';
import { DisclosureSummary } from '../../../ui/DisclosureSummary';
import { formatMessage, useTextState, errorText, t, message as msg, useLocale, locale } from '../../../localization/localization';
import { useEffect, useRef, useState } from 'react';
import { connectionSettings, type ConnectionRecord, type ConnectionDiagnostic } from '../../../../shared/contracts';
import { ConnectionFieldError, type ConnectionParameterDraft } from './connection-parameter-draft';
import { api, ApiError } from '../../../platform/api';

export function ConnectionTools({ connection, parameters, connectionId, apiKey, disabled, revealFieldError, onSignInRequired }: {
  onSignInRequired: () => void;
  connection: ConnectionRecord; parameters: ConnectionParameterDraft; connectionId?: string; apiKey?: string; disabled: boolean;
  revealFieldError: (form: HTMLFormElement, error: ConnectionFieldError) => void;
}) {
  useLocale();
  const [result, setResult] = useState<ConnectionDiagnostic | null>(null), [error, setError] = useTextState('');
  const [testing, setTesting] = useState(false);
  const attempt = useRef(0);
  const signature = JSON.stringify([connection, parameters, connectionId, apiKey]);
  useEffect(() => {
    attempt.current++; setResult(null); setError(''); setTesting(false);
  }, [signature]);
  useEffect(() => () => { attempt.current++; }, []);
  async function diagnose(action: 'check' | 'test', form: HTMLFormElement | null) {
    // Validate the visible draft before using the last parsed numeric values for a test request.
    if (form?.querySelector('[role="tabpanel"] input:invalid') && !form.reportValidity()) return;
    const id = ++attempt.current; setTesting(true); setResult(null); setError('');
    try {
      const input = connectionSettings(connectionFromDraft(connection, parameters, apiKey));
      const value = await api<ConnectionDiagnostic>('/connections/diagnose', 'POST', { action, connection: input, connectionId, apiKey });
      if (attempt.current === id) setResult(value);
    } catch (error) {
      if (attempt.current !== id) return;
      if (error instanceof ApiError && error.localized?.key === 'chatgpt.sign_in_required') onSignInRequired();
      if (form && error instanceof ConnectionFieldError) revealFieldError(form, error);
      else if (form && error instanceof ApiError && error.code === 'saved_key_endpoint_changed') {
        revealFieldError(form, new ConnectionFieldError(error.localized ?? msg('errors.enter_an_api_key_for_the_changed_endpoint'), 'apiKey'));
      }
      else setError(errorText(error, msg('libraries.connection_test_failed')));
    }
    finally { if (attempt.current === id) setTesting(false); }
  }
  return <section className="settings-section connection-tools">
    <h3>{t('libraries.connection_diagnostics')}</h3>
    <div className="actions"><button type="button" className="secondary" disabled={disabled || testing} onClick={event => void diagnose('check', event.currentTarget.form)}>{t("libraries.check_connection")}</button><button type="button" className="secondary" disabled={disabled || testing} onClick={event => void diagnose('test', event.currentTarget.form)}>{t("libraries.send_test_message")}</button></div>
    {connection.chatgptAccountId === undefined && <p className="small muted connection-help">{t("libraries.enter_your_provider_s_api_key_above")}</p>}
    {testing && <p className="small" role="status">{t("libraries.testing_connection")}</p>}
    {error && <InlineNotice message={error} />}
    {result && <div className="connection-test-result" role="status"><p className="small connection-success">{formatMessage(result.localized ?? result.message)}</p>{result.request && <><p className="small">{result.usage ? t("libraries.token_usage_input_output", { value: result.usage.inputTokens.toLocaleString(locale()), value2: result.usage.outputTokens.toLocaleString(locale()) }) : t("libraries.token_usage_unavailable")}</p><details><DisclosureSummary>{t("libraries.test_request_and_response")}</DisclosureSummary><pre>{JSON.stringify({ request: { ...result.request, body: requestWireBody(result.request) }, response: result.response, usage: result.usage }, null, 2)}</pre></details></>}</div>}
  </section>;
}
