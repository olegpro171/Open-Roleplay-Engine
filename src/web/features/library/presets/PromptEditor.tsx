import { useStickyLibraryHeader } from '../LibraryHeader';
import { PromptBlocks } from './PromptBlocks';
import { DisclosureSummary } from '../../../ui/DisclosureSummary';
import { t, useLocale } from '../../../localization/localization';
import { defaultRegenerationInstructions, defaultContinuationInstruction, defaultImpersonateInstruction, defaultOpeningInstruction } from '../../../../shared/default-prompt';
import { newId } from '../../../platform/uuid';
import { Icon } from '../../../ui/Icon';
import { useCallback, useId, useMemo, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { impersonateBlockIds, singlePromptMarkers, markerLabel, type PromptBlock, type PromptPreset } from '../../../../shared/library';
import { EditorNameField } from '../../../ui/editors/LibraryEditorFields';
import { EditorTokenEstimates, EditorTokenLabel } from '../../../ui/editors/EditorTokenEstimate';
import { PromptMarkerTools, type MarkerRepair } from './PromptMarkerTools';
import { promptMarkerSources } from './prompt-marker-coverage';
import { EditorTabs } from '../../../ui/editors/EditorTabs';
import { EditorTextarea } from '../../../ui/editors/EditorTextarea';

function PromptActionSection({ title, custom, children }: { title: string; custom: boolean; children: ReactNode }) {
  useLocale();
  const [open, setOpen] = useState(false);
  return <details className="editor-disclosure library-editor-disclosure prompt-action" open={open}
    onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary>
      <span>{title}</span>
      <small className="muted">{t(custom ? 'libraries.prompt_instruction_custom' : 'libraries.prompt_instruction_default')}</small>
    </DisclosureSummary>
    {open && <div className="prompt-action-fields">{children}</div>}
  </details>;
}

function PromptInstructionField({ label, help, value, change }: {
  label: string; help: string; value: string; change: (text: string) => void;
}) {
  const id = useId();
  return <div className="prompt-instruction-field">
    <div>
      <label htmlFor={id}><EditorTokenLabel id={`${id}-tokens`} label={label} value={value}
        options={{ omitBlank: true, visibleOnly: true }} /></label>
      <small className="muted" id={`${id}-help`}>{help}</small>
    </div>
    <EditorTextarea id={id} aria-label={label} aria-describedby={`${id}-help ${id}-tokens`} maxLength={100_000}
      value={value} onChange={event => change(event.target.value)} />
  </div>;
}

function RegenerationFields({ value, change }: { value: PromptPreset; change: (value: PromptPreset) => void }) {
  useLocale();
  const instructions = value.regenerationInstructions;
  const custom = Object.values(instructions ?? {}).some(text => text?.trim());
  return <PromptActionSection title={t('turn_controls.regenerate')} custom={custom}>
    {(['before', 'after', 'guidance'] as const).map(key => <PromptInstructionField key={key}
      label={t(`regenerate.${key}`)}
      help={key === 'guidance' ? t('regenerate.help', { variable: '{{guidance}}' }) : t(`regenerate.${key}_help`)}
      value={instructions?.[key] ?? defaultRegenerationInstructions[key]}
      change={text => change({ ...value, regenerationInstructions: { ...instructions, [key]: text } })} />)}
    <details className="editor-disclosure regeneration-reference">
      <DisclosureSummary>{t('libraries.how_prompt_is_assembled')}</DisclosureSummary>
      <div className="regeneration-reference-body">
        <p>{t('regenerate.assembly_sources')}</p>
        <dl>
          <dt>{t('regenerate.with_previous')}</dt><dd>{t('regenerate.assembly_placement')}</dd>
          <dt>{t('regenerate.without_previous')}</dt><dd>{t('regenerate.assembly_options')}</dd>
        </dl>
      </div>
    </details>
  </PromptActionSection>;
}

function ImpersonateBlocks({ value, change }: { value: PromptPreset; change: (value: PromptPreset) => void }) {
  const selected = impersonateBlockIds(value.blocks);
  function toggle(block: PromptBlock, checked: boolean) {
    const blocks = value.blocks.map(other => {
      if (other.id === block.id) return { ...block, impersonate: checked };
      if (block.kind === 'marker' && singlePromptMarkers.has(block.marker) && other.kind === 'marker' && other.marker === block.marker) {
        return { ...other, impersonate: false };
      }
      return other;
    });
    change({ ...value, blocks });
  }
  return <details className="editor-disclosure impersonate-blocks" aria-label={t('impersonate.blocks')}>
    <DisclosureSummary>{t('impersonate.blocks')}</DisclosureSummary>
    <div className="editor-disclosure-content">
      <small className="muted">{t('impersonate.blocks_help')}</small>
      {value.blocks.map(block => <label key={block.id} className="checkbox">
        <input type="checkbox" checked={selected.has(block.id)} onChange={event => toggle(block, event.target.checked)} />
        {block.name.trim() || t('libraries.block_name')}
      </label>)}
      <label className="checkbox">
        <input type="checkbox" checked={value.includeImpersonateInstruction ?? true}
          onChange={event => change({ ...value, includeImpersonateInstruction: event.target.checked })} />
        {t('impersonate.instruction')}
      </label>
    </div>
  </details>;
}

const promptEditorTabs = [
  ['main', 'libraries.main_prompt'],
  ['instructions', 'libraries.action_instructions'],
] as const;
export type PromptEditorTab = (typeof promptEditorTabs)[number][0];

export function PromptEditor({ value, change, activeTab, setActiveTab }: { value: PromptPreset; change: (value: PromptPreset) => void; activeTab: PromptEditorTab; setActiveTab: (tab: PromptEditorTab) => void }) {
  useLocale();
  const id = useId();
  const header = useStickyLibraryHeader(true);
  const [revealId, setRevealId] = useState<string>();
  const finishReveal = useCallback(() => setRevealId(undefined), []);
  const sources = useMemo(() => promptMarkerSources(value.blocks), [value.blocks]);
  const atLimit = value.blocks.length >= 100;
  function reveal(id: string) {
    setActiveTab('main');
    setRevealId(id);
  }
  function append(block: PromptBlock) {
    if (atLimit) return;
    change({ ...value, blocks: [...value.blocks, block] });
    return block.id;
  }
  function repairMarker(command: MarkerRepair) {
    if (command.kind === 'enable') {
      change({ ...value, blocks: value.blocks.map(block => block.id === command.id ? { ...block, enabled: true } : block) });
      return command.id;
    }
    const { marker, fields } = command;
    return append({ id: newId(), kind: 'marker', name: markerLabel(marker), marker, ...(fields ? { fields } : {}), enabled: true, role: 'system' });
  }
  return <EditorTokenEstimates>
    <EditorNameField asTitle value={value.name} change={name => change({ ...value, name })} />
    <header className="prompt-editor-header" ref={header}>
      <EditorTabs id={id} label={t('libraries.prompt_editor_sections')} tabs={promptEditorTabs}
        active={activeTab} select={setActiveTab} className="tabs library-editor-tabs" />
      <div className="prompt-editor-tools">
        {activeTab === 'main' && <button type="button" className="quiet" aria-label={t('libraries.add_text_block')}
          disabled={atLimit} onClick={() => {
            const id = append({ id: newId(), name: 'Text', enabled: true, kind: 'text', role: 'system', text: '' });
            if (id) reveal(id);
          }}>
          <Icon name="Plus" />{t('libraries.text_block')}
        </button>}
        <PromptMarkerTools main={activeTab === 'main'} sources={sources} repair={repairMarker} goTo={reveal} atLimit={atLimit} />
      </div>
    </header>
    <div role="tabpanel" id={`${id}-main-panel`} aria-labelledby={`${id}-main-tab`} hidden={activeTab !== 'main'}
      onInvalid={() => {
        // Reveal invalid block fields before the browser moves focus to the first one.
        if (activeTab !== 'main') flushSync(() => setActiveTab('main'));
      }}>
      <PromptBlocks value={value} change={change} sources={sources} revealId={revealId} finishReveal={finishReveal} />
    </div>
    <div role="tabpanel" id={`${id}-instructions-panel`}
      aria-labelledby={`${id}-instructions-tab`} hidden={activeTab !== 'instructions'}>
      <RegenerationFields value={value} change={change} />
      <PromptActionSection title={t('continue.action')} custom={Boolean(value.continuationInstruction?.trim())}>
        <PromptInstructionField label={t('continue.instruction')} help={t('continue.instruction_help')}
          value={value.continuationInstruction ?? defaultContinuationInstruction}
          change={continuationInstruction => change({ ...value, continuationInstruction })} />
      </PromptActionSection>
      <PromptActionSection title={t('impersonate.action')} custom={Boolean(value.impersonateInstruction?.trim())}>
        <PromptInstructionField label={t('impersonate.instruction')} help={t('impersonate.help', { variable: '{{draft}}' })}
          value={value.impersonateInstruction ?? defaultImpersonateInstruction}
          change={impersonateInstruction => change({ ...value, impersonateInstruction })} />
        <ImpersonateBlocks value={value} change={change} />
      </PromptActionSection>
      <PromptActionSection title={t('libraries.opening_scene')} custom={Boolean(value.openingInstruction?.trim())}>
        <PromptInstructionField label={t('opening.instruction')} help={t('opening.instruction_help')}
          value={value.openingInstruction ?? defaultOpeningInstruction}
          change={openingInstruction => change({ ...value, openingInstruction })} />
      </PromptActionSection>
    </div>
  </EditorTokenEstimates>;
}
