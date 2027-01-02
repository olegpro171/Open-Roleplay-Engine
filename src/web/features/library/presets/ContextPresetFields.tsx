import { NumberInput } from '../../../ui/controls/NumberInput';
import { RangeSlider, RangeTicks } from '../../../ui/controls/RangeSlider';
import { DisclosureSummary } from '../../../ui/DisclosureSummary';
import { useId, useRef, useState } from 'react';
import { EditorNameField, revealInvalidField } from '../../../ui/editors/LibraryEditorFields';
import type { MessageKey } from '../../../../shared/localization';
import { defaultSummaryPercent } from '../../../../shared/default-context-preset';
import type { ContextPreset } from '../../../../shared/context';
import type { Connection } from '../../../../shared/contracts';
import type { Saved } from '../../../../shared/library';
import { Dropdown } from '../../../ui/controls/Dropdown';
import { EditorTabs } from '../../../ui/editors/EditorTabs';
import { EditorTokenEstimates, LiveEditorTokenCount } from '../../../ui/editors/EditorTokenEstimate';
import { t, useLocale } from '../../../localization/localization';

const tabs = [['memory', 'libraries.memory_settings'], ['prompts', 'labels.library.prompts']] as const;
type ContextTab = (typeof tabs)[number][0];
const prompts = [
  ['extractionPrompt', 'libraries.extraction_heading', 'libraries.first_layer_extraction_prompt', 'libraries.extraction_help'],
  ['promotionPrompt', 'libraries.combining_summaries', 'libraries.higher_layer_compression_prompt', 'libraries.compression_help'],
  ['repairPrompt', 'libraries.repair_heading', 'libraries.repair_prompt', 'libraries.repair_receives_the_existing_summary_and_before'],
] as const;

const summaryPercentStops = Array.from({ length: 20 }, (_, index) => (index + 1) * 5);
const summaryPercentAdvice: Record<keyof typeof defaultSummaryPercent, {
  low: number; high: number; lowMessage: MessageKey; highMessage: MessageKey;
}> = {
  extraction: { low: 15, high: 65, lowMessage: 'libraries.summary_extraction_low', highMessage: 'libraries.summary_extraction_high' },
  promotion: { low: 25, high: 80, lowMessage: 'libraries.summary_promotion_low', highMessage: 'libraries.summary_promotion_high' },
};

export function ContextPresetFields({ value, change, connections }: {
  value: ContextPreset; change: (value: ContextPreset) => void; connections: Pick<Saved<Connection>, 'id' | 'name' | 'model'>[];
}) {
  useLocale();
  const id = useId();
  const [active, select] = useState<ContextTab>('memory');

  const lastPercent = useRef(value.summaryPercent ?? defaultSummaryPercent);
  const lastTokenFloor = useRef(value.minTailTokens ?? 3_000);

  function numberField(field: 'minTail' | 'minTailTokens' | 'batchSize' | 'summaryTokens' | 'promotionGroup' | 'retainedPerLevel',
    label: MessageKey, help: MessageKey, min: number, max = 50_000) {
    return <label className="library-editor-setting" key={field}>
      <span>{t(label)}<small className="muted" id={`${id}-${field}-help`}>{t(help)}</small></span>
      <NumberInput aria-label={t(label)} aria-describedby={`${id}-${field}-help`} draftField={field}
        required min={min} max={max} value={value[field] ?? 0} onChange={number => change({ ...value, [field]: number })} />
    </label>;
  }
  function percentField(field: keyof typeof defaultSummaryPercent, label: MessageKey) {
    const rates = value.summaryPercent;
    if (!rates) return null;
    const percent = rates[field];
    const sliderValue = Math.max(5, Math.round(percent / 5) * 5);
    const defaultValue = defaultSummaryPercent[field];
    const defaultLabel = t('controls.range_default_percent', { value: defaultValue });
    const sliderId = `${id}-${field}-percent`;
    const defaultId = `${sliderId}-default`;
    const savedId = `${sliderId}-saved`;
    const warningId = `${sliderId}-warning`;
    const offStep = sliderValue !== percent;
    const { low, high, lowMessage, highMessage } = summaryPercentAdvice[field];
    const warning = percent <= low ? lowMessage : percent >= high ? highMessage : null;
    const hints = [defaultId, offStep && savedId, warning && warningId].filter(Boolean).join(' ');
    return <div className="range-field memory-percentage">
      <div className="memory-percentage-heading">
        <label htmlFor={sliderId}>{t(label)}</label>
        <span aria-hidden="true">{percent}%</span>
      </div>
      <RangeSlider id={sliderId} min={5} max={100} step={5} value={sliderValue}
        aria-valuetext={`${percent}%`} aria-describedby={hints} onChange={event => change({
          ...value, summaryPercent: { ...rates, [field]: Number(event.target.value) },
        })} />
      <RangeTicks stops={summaryPercentStops} label={stop => stop === 5 || stop === 100 ? `${stop}%` : undefined}
        defaultStop={{ value: defaultValue, label: defaultLabel, id: defaultId }} />
      {offStep && <small className="muted" id={savedId}>{t('libraries.summary_percent_saved', { value: percent })}</small>}
      <div role="status" id={warningId}>{warning && <p className="memory-percentage-warning">{t(warning)}</p>}</div>
    </div>;
  }

  return <>
    <div className="library-editor-identity">
      <EditorNameField value={value.name} change={name => change({ ...value, name })} />
      <label>{t('libraries.summarization_connection')}
        <Dropdown aria-label={t('libraries.summarization_connection')} value={value.connectionId ?? ''}
          onChange={connectionId => change({ ...value, connectionId: connectionId || null })}
          options={[{ value: '', label: t('libraries.same_as_current_chat_connection') },
            ...connections.map(connection => ({ value: connection.id, label: `${connection.name} — ${connection.model}` }))]} />
      </label>
    </div>
    <EditorTabs id={id} label={t('libraries.context_editor_sections')} tabs={tabs} active={active} select={select} className="tabs library-editor-tabs" />
    <div id={`${id}-memory-panel`} role="tabpanel" aria-labelledby={`${id}-memory-tab`} hidden={active !== 'memory'}
      onInvalid={event => revealInvalidField(event, () => select('memory'))}>
      <section className="settings-section">
        <h3>{t('libraries.turns_and_summaries')}</h3>
        <label className="checkbox"><input type="checkbox" checked={value.minTailTokens !== undefined}
          onChange={event => {
            if (value.minTailTokens !== undefined) lastTokenFloor.current = value.minTailTokens;
            change({ ...value, minTailTokens: event.target.checked ? lastTokenFloor.current : undefined });
          }} />{t('libraries.use_token_tail')}</label>
        {value.minTailTokens === undefined
          ? numberField('minTail', 'libraries.minimum_verbatim_turns', 'libraries.minimum_verbatim_help', 0)
          : numberField('minTailTokens', 'libraries.minimum_verbatim_tokens', 'libraries.minimum_verbatim_tokens_help', 0, 10_000_000)}
        {numberField('batchSize', 'libraries.turns_per_batch', 'libraries.turn_batch_help', 1)}
        <label className="checkbox"><input type="checkbox" checked={Boolean(value.summaryPercent)}
          onChange={event => {
            if (value.summaryPercent) lastPercent.current = value.summaryPercent;
            change({ ...value, summaryPercent: event.target.checked ? lastPercent.current : undefined });
          }} />{t('libraries.use_source_percent')}</label>
        {value.summaryPercent ? percentField('extraction', 'libraries.extraction_percent')
          : numberField('summaryTokens', 'libraries.requested_summary_tokens', 'libraries.summary_target_help', 1, 1_000_000)}
      </section>
      <section className="settings-section">
        <h3>{t('libraries.combining_summaries')}</h3>
        {percentField('promotion', 'libraries.promotion_percent')}
        {numberField('promotionGroup', 'libraries.summaries_per_promotion', 'libraries.promotion_group_help', 2)}
        {numberField('retainedPerLevel', 'libraries.retain_summaries_per_level', 'libraries.retain_per_level_help', 0)}
      </section>
    </div>
    <div id={`${id}-prompts-panel`} role="tabpanel" aria-labelledby={`${id}-prompts-tab`} hidden={active !== 'prompts'}
      onInvalid={event => revealInvalidField(event, () => select('prompts'))}>
      <EditorTokenEstimates>{prompts.map(([field, heading, label, help]) => <details key={field} className="editor-disclosure library-editor-disclosure" open={field === 'extractionPrompt'}>
        <DisclosureSummary>{t(heading)}</DisclosureSummary>
        <div className="context-preset-prompt-body">
          <p id={`${id}-${field}-help`} className="small muted">{t(help)}</p>
          <LiveEditorTokenCount id={`${id}-${field}-tokens`} value={value[field]} options={{ omitBlank: true, visibleOnly: true }} />
          <textarea required aria-label={t(label)} aria-describedby={`${id}-${field}-help ${id}-${field}-tokens`} value={value[field]}
            maxLength={100_000} onChange={event => change({ ...value, [field]: event.target.value })} />
        </div>
      </details>)}</EditorTokenEstimates>
      <p className="small muted context-preset-variables">{t('libraries.context_prompt_variables', {
        tokens: '{{target_tokens}}', level: '{{level}}', user: '{{user}}', character: '{{char}}',
      })}</p>
    </div>
  </>;
}
