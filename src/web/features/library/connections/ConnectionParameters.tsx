import { DisclosureSummary } from '../../../ui/DisclosureSummary';
import { useId } from 'react';
import { numericConnectionParameters, reasoningEffortSchema, stopSequenceLimit, stopSequenceMaxLength, type NumericConnectionParameter } from '../../../../shared/connection-parameters';
import { Dropdown } from '../../../ui/controls/Dropdown';
import { ConnectionJsonEditor } from './ConnectionJsonEditor';
import { EditorTextarea } from '../../../ui/editors/EditorTextarea';
import { EditorFieldError } from '../../../ui/editors/LibraryEditorFields';
import { formatMessage, t, useLocale } from '../../../localization/localization';
import type { ConnectionFieldError, ConnectionParameterDraft } from './connection-parameter-draft';

export function ConnectionParameters({ planEfforts, draft, change, disabled, fieldError, clearFieldError }: {
  planEfforts?: (typeof reasoningEffortSchema.options)[number][];
  draft: ConnectionParameterDraft;
  disabled: boolean;
  change: (draft: ConnectionParameterDraft) => void;
  fieldError?: ConnectionFieldError;
  clearFieldError: (field: NumericConnectionParameter) => void;
}) {
  useLocale();
  const fieldHelpId = useId();
  const reasoningHelpId = useId();
  const { builtInParameters } = draft;
  const { numbers, stop, reasoning_effort: reasoningEffort } = builtInParameters;
  function changeBuiltIn(patch: Partial<typeof builtInParameters>) {
    change({ ...draft, builtInParameters: { ...builtInParameters, ...patch } });
  }
  function numericField(key: NumericConnectionParameter, label: string) {
    const { minValue, maxValue } = numericConnectionParameters[key];
    const inputMode = minValue === 0 ? 'decimal' : 'text';
    const help = key === 'temperature' || key === 'top_p'
      ? t('connection_parameters.range', { min: String(minValue), max: String(maxValue) })
      : undefined;
    const helpId = `${fieldHelpId}-${key}`;
    const errorId = `${helpId}-error`;
    const error = fieldError?.field === key ? formatMessage(fieldError.localized) : undefined;
    return <label className="library-editor-setting connection-setting"><span>{label}</span>
      <input name={key} aria-label={label} type="text" inputMode={inputMode} aria-invalid={error ? true : undefined}
        aria-describedby={[help && helpId, error && errorId].filter(Boolean).join(' ') || undefined}
        value={numbers[key] ?? ''} placeholder={t('connection_parameters.provider_default')} onChange={event => {
        clearFieldError(key);
        const next = { ...numbers };
        if (event.target.value === '') delete next[key];
        else next[key] = event.target.value;
        changeBuiltIn({ numbers: next });
      }} />
      {help && <small className="muted" id={helpId}>{help}</small>}
      <EditorFieldError id={errorId} error={error} />
    </label>;
  }
  const stopSequences = Array.isArray(stop) ? stop : stop === undefined ? [] : [stop];
  function changeStop(index: number, value: string) {
    changeBuiltIn({ stop: Array.isArray(stop) ? stop.map((sequence, position) => position === index ? value : sequence) : value });
  }
  function removeStop(index: number) {
    const remaining = stopSequences.filter((_, position) => position !== index);
    changeBuiltIn({ stop: remaining.length ? remaining : undefined });
  }
  const unsupported = planEfforts && reasoningEffort && !planEfforts.includes(reasoningEffort);
  const reasoning = <div className="settings-section" data-reasoning-effort>
      <label className="library-editor-setting connection-setting">
        <span>{t('connection_parameters.reasoning_effort')}</span>
        <Dropdown aria-label={t('connection_parameters.reasoning_effort')} aria-describedby={reasoningHelpId}
          disabled={disabled} value={reasoningEffort ?? ''}
          onChange={value => {
            const choice = reasoningEffortSchema.safeParse(value);
            changeBuiltIn({ reasoning_effort: choice.success ? choice.data : undefined });
          }}
          options={[
            ...(unsupported ? [{ value: reasoningEffort, label: reasoningEffort, disabled: true }] : []),
            { value: '', label: t('connection_parameters.provider_default') },
            ...(planEfforts ?? reasoningEffortSchema.options).map(effort => ({ value: effort, label: effort })),
          ]} />
        <small className="muted" id={reasoningHelpId}>
          {t(unsupported ? 'chatgpt.reasoning_unsupported' : 'connection_parameters.reasoning_effort_help')}
        </small>
      </label>
    </div>;
  if (planEfforts) return reasoning;
  return <>
    {reasoning}
    <section className="settings-section">
      <h3>{t('libraries.sampling')}</h3>
      {numericField('temperature', t('connection_parameters.temperature'))}
      {numericField('top_p', t('connection_parameters.top_p'))}
      <details className="connection-sampling-help">
        <DisclosureSummary>{t('connection_parameters.sampling_help')}</DisclosureSummary>
        <p>{t('connection_parameters.temperature_help')}</p>
        <p>{t('connection_parameters.top_p_help')}</p>
      </details>
    </section>
    <details className="editor-disclosure library-editor-disclosure connection-advanced">
      <DisclosureSummary>{t('connection_parameters.advanced')}</DisclosureSummary>
      <div className="connection-advanced-fields">
        {numericField('presence_penalty', t('connection_parameters.presence_penalty'))}
        {numericField('frequency_penalty', t('connection_parameters.frequency_penalty'))}
        {numericField('seed', t('connection_parameters.seed'))}
        {stopSequences.map((sequence, index) => <div className="connection-stop-field" key={index}>
          <label>{t('connection_parameters.stop_sequence', { number: index + 1 })}
            <EditorTextarea className="connection-stop-sequence" rows={2} maxLength={stopSequenceMaxLength} value={sequence} onChange={event => changeStop(index, event.target.value)} />
          </label>
          <div className="actions">
            <button type="button" className="text-link" aria-label={t('connection_parameters.remove_stop', { number: index + 1 })}
              onClick={() => removeStop(index)}>{t('connection_parameters.remove')}</button>
          </div>
        </div>)}
        <div className="actions">
          {stopSequences.length < stopSequenceLimit && <button type="button" className="secondary"
            onClick={() => changeBuiltIn({ stop: stop === undefined ? '' : [...stopSequences, ''] })}>{t('connection_parameters.add_stop')}</button>}
          {Array.isArray(stop) && stop.length === 0 && <button type="button" className="secondary"
            onClick={() => changeBuiltIn({ stop: undefined })}>{t('connection_parameters.reset_stop')}</button>}
        </div>
        <ConnectionJsonEditor draft={draft} disabled={disabled} onChange={parameters => change({ ...draft, parameters })} />
      </div>
    </details>
  </>;
}
