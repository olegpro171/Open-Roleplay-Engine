import { FadingLabel } from '../../../ui/controls/FadingLabel';
import { moveListItem, useListReorder } from '../../../ui/editors/useListReorder';
import { t, message as msg, useLocale } from '../../../localization/localization';
import { characterFieldLabel, markerLabel as localizedMarkerLabel, shortMarkerLabel, stateLabel } from '../../../localization/localization-labels';
import { Icon } from '../../../ui/Icon';
import { useConfirmation } from '../../../ui/dialogs/Confirmation';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { characterFields, markers, markerLabel, type PromptBlock, type PromptPreset } from '../../../../shared/library';
import { EstimatedEditorTextarea } from '../../../ui/editors/LibraryEditorFields';
import { EditorTokenCount, useEditorTokenEstimate } from '../../../ui/editors/EditorTokenEstimate';
import { MarkerOptionDescription } from './PromptMarkerTools';
import { markerOccupied, otherActivePlacements, type MarkerSource } from './prompt-marker-coverage';
import { EditorTextarea } from '../../../ui/editors/EditorTextarea';
import { Dropdown } from '../../../ui/controls/Dropdown';

export function PromptBlocks({ value, change, sources, revealId, finishReveal }: {
  value: PromptPreset; change: (value: PromptPreset) => void; sources: MarkerSource[]; revealId?: string; finishReveal: () => void;
}) {
  useLocale();
  const listId = useId();
  const roleOptions = (['system', 'user', 'assistant'] as const).map(role => ({ value: role, label: stateLabel(role) }));
  const confirm = useConfirmation();
  function updateBlock(next: PromptBlock, index: number) {
    const previous = value.blocks[index];
    const blocks = value.blocks.map((block, i) => i === index ? next : block);
    if (next.kind === 'marker' && next.enabled &&
      (!previous.enabled || previous.kind !== 'marker' || previous.marker !== next.marker)) {
      const active = otherActivePlacements(sources, next);
      if (active.length) {
        confirm({
          tone: 'warning',
          title: msg('marker_picker.switch_title', { target: `#${index + 1} ${next.name}`, source: shortMarkerLabel(next.marker) }),
          message: msg('marker_picker.switch_detail', { current: active.map(p => `#${p.position} ${p.block.name}`).join(', ') }),
          actionLabel: msg('marker_picker.switch_action'),
          onConfirm: () => change({ ...value, blocks: blocks.map(block => active.some(p => p.block.id === block.id)
            ? { ...block, enabled: false } : block) }),
        });
        return;
      }
    }
    change({ ...value, blocks });
  }
  function move(from: number, to: number) {
    if (to < 0 || to >= value.blocks.length || from === to) return;
    change({ ...value, blocks: moveListItem(value.blocks, from, to) });
  }
  const reorder = useListReorder(move);
  return <div className="prompt-blocks" {...reorder.list}>{value.blocks.map((block, index) => <PromptBlockEditor key={block.id}
    block={block} index={index} count={value.blocks.length} listId={listId} roleOptions={roleOptions} reorder={reorder} move={move}
    sources={sources} reveal={block.id === revealId} finishReveal={finishReveal}
    update={next => updateBlock(next, index)}
    remove={() => change({ ...value, blocks: value.blocks.filter((_, i) => i !== index) })} />)}</div>;
}

function PromptBlockEditor({ block, sources, reveal, finishReveal, index, count, listId, roleOptions, reorder, move, update, remove }: {
  block: PromptBlock; sources: MarkerSource[]; reveal: boolean; finishReveal: () => void; index: number; count: number; listId: string;
  roleOptions: { value: PromptBlock['role']; label: string }[]; reorder: ReturnType<typeof useListReorder>;
  move: (from: number, to: number) => void; update: (block: PromptBlock) => void; remove: () => void;
}) {
  const [expanded, setExpanded] = useState(reveal);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!reveal) return;
    if (!expanded) { setExpanded(true); return; }
    content.current?.querySelector<HTMLElement>('textarea, [role="combobox"]')?.focus();
    finishReveal();
  }, [reveal, expanded, finishReveal]);
  const textBlock = block.kind === 'text';
  const { tokens, estimateNode } = useEditorTokenEstimate<HTMLDivElement>(textBlock ? block.text : undefined, { visibleOnly: true });
  const position = index + 1;
  const hasOriginalRoles = block.kind === 'marker' && block.marker === 'messages';
  const roleLabel = hasOriginalRoles ? t('libraries.original_roles') : stateLabel(block.role);
  const blockId = `${listId}-${position}`;
  const summaryEstimateId = `${blockId}-summary-tokens`;
  const nameEstimateId = `${blockId}-name-tokens`;
  const textEstimateId = `${blockId}-text-tokens`;
  // Draft recovery accepts incomplete presets, including conflicts made by older editors.
  const conflicting = block.enabled ? otherActivePlacements(sources, block) : [];
  const placementError = conflicting.length && block.kind === 'marker' ? t('marker_picker.duplicate', {
    source: shortMarkerLabel(block.marker), positions: [position, ...conflicting.map(p => p.position)].sort((a, b) => a - b).map(n => `#${n}`).join(', '),
  }) : '';
  const collapsedMarker = block.kind === 'marker' && !expanded;
  const collapsedEstimate = textBlock && !expanded;
  const disclosureLabel = t(expanded ? 'libraries.collapse_block_number' : 'libraries.expand_block_number', { number: position });
  const toggle = () => setExpanded(!expanded);
  return <section className={`prompt-block${reorder.rowClass(index, count)}`} aria-label={t('libraries.prompt_block', { value: position })}>
    <div className="block-heading" ref={estimateNode}>
      <span {...reorder.handle(index, block.id)} title={t('libraries.drag_to_reorder')} className="drag-handle" aria-label={t('libraries.drag_block', { value: position })}><Icon name="Menu" /></span>
      <label className="block-enabled">
        <input type="checkbox" aria-label={t('libraries.enable_block', { value: position })} checked={block.enabled}
          ref={field => { field?.setCustomValidity(placementError); }}
          onChange={event => update({ ...block, enabled: event.target.checked })} />
      </label>
      <button type="button" className="quiet block-summary" aria-expanded={expanded} aria-controls={`${blockId}-fields`}
        aria-labelledby={`${blockId}-name ${blockId}-disclosure`}
        aria-describedby={collapsedEstimate || collapsedMarker ? `${blockId}-role ${summaryEstimateId}` : `${blockId}-role`} onClick={toggle}>
        <span className="block-summary-text">
          <span className="block-summary-title">
            <FadingLabel id={`${blockId}-name`} className="block-summary-name" label={block.name.trim() ? block.name : t('libraries.block_name')} />
            {collapsedMarker && <small id={summaryEstimateId} className="marker-type-label" title={shortMarkerLabel(block.marker)}>{t('libraries.marker')}</small>}
            {collapsedEstimate && <EditorTokenCount id={summaryEstimateId} tokens={tokens} />}
          </span>
          <span id={`${blockId}-role`} className="small muted">{roleLabel}</span>
        </span>
        <Icon name={expanded ? 'ArrowShortTop' : 'ArrowShortBottom'} />
        <span id={`${blockId}-disclosure`} className="sr-only">{disclosureLabel}</span>
      </button>
      <div className="block-fields" id={`${blockId}-fields`} data-expanded={expanded}>
        <label className="block-name">
          <span className="block-name-label" aria-hidden="true">{t('libraries.block_name')}</span>
          <span className="block-name-entry">
            <input required aria-label={t('libraries.block_name')} value={block.name}
              aria-describedby={collapsedEstimate || collapsedMarker ? nameEstimateId : undefined}
              onInvalid={() => {
                // The collapsed name still participates in native form validation.
                if (!expanded) flushSync(() => setExpanded(true));
              }}
              onChange={event => update({ ...block, name: event.target.value })} />
            {collapsedMarker && <small id={nameEstimateId} className="marker-type-label" title={shortMarkerLabel(block.marker)}>{t('libraries.marker')}</small>}
            {collapsedEstimate && <EditorTokenCount id={nameEstimateId} tokens={tokens} />}
          </span>
        </label>
        <button type="button" className="quiet block-toggle" aria-expanded={expanded} aria-controls={`${blockId}-content`}
          title={t(expanded ? 'libraries.collapse_block' : 'libraries.expand_block')}
          aria-label={disclosureLabel} aria-describedby={collapsedEstimate || collapsedMarker ? nameEstimateId : undefined} onClick={toggle}>
          <Icon name={expanded ? 'ArrowShortTop' : 'ArrowShortBottom'} />
        </button>
        <div className="block-settings">
          <div className="block-role">
            {hasOriginalRoles
              ? <span className="small muted">{roleLabel}</span>
              : <Dropdown aria-label={t('libraries.role_for_block', { value: position })} value={block.role} options={roleOptions} minMenuWidth={176}
                  onChange={selected => {
                    const role = roleOptions.find(option => option.value === selected);
                    if (role) update({ ...block, role: role.value });
                  }} />}
          </div>
          <div className="block-actions">
            <button type="button" className="quiet" title={t('libraries.move_up')} aria-label={t('libraries.move_block_up', { value: position })}
              disabled={index === 0} onClick={() => move(index, index - 1)}><Icon name="ArrowLongTop" /></button>
            <button type="button" className="quiet" title={t('libraries.move_down')} aria-label={t('libraries.move_block_down', { value: position })}
              disabled={index === count - 1} onClick={() => move(index, index + 1)}><Icon name="ArrowLongBottom" /></button>
            <button type="button" className="quiet" title={t('libraries.delete_block')} aria-label={t('libraries.remove_block', { value: position })}
              onClick={remove}><Icon name="TrashOutline" /></button>
          </div>
        </div>
        {expanded && <div ref={content} className="block-content" id={`${blockId}-content`}>
          {textBlock ? <label>
            <span className="editor-token-label">
              <span>{t('libraries.block_text')}</span><EditorTokenCount id={textEstimateId} tokens={tokens} />
            </span>
            <EditorTextarea aria-label={t('libraries.block_text')} aria-describedby={textEstimateId}
              value={block.text} onChange={event => update({ ...block, text: event.target.value })} />
          </label> : <>
            <label>{t("libraries.marker_source")}<Dropdown aria-label={t("libraries.marker_source_for_block", { value: index + 1 })} value={block.marker} onChange={selected => {
              const marker = markers.find(marker => marker === selected);
              if (!marker || marker === block.marker) return;
              const { fields: _fields, fallback: _fallback, allowDepthPrompt: _allowDepthPrompt, ...base } = block;
              update({ ...base, name: block.name === 'Marker' || block.name === markerLabel(block.marker) ? markerLabel(marker) : block.name, marker, ...(marker === 'character' ? { fields: [...characterFields] } : {}) });
            }} options={sources.map(source => ({
              value: source.marker, label: localizedMarkerLabel(source.marker),
              disabled: block.enabled && markerOccupied(source) && source.marker !== block.marker,
              description: <MarkerOptionDescription source={source} currentBlockId={source.marker === block.marker ? block.id : undefined} />,
            }))} /></label>
            {(block.marker === 'card_system_prompt' || block.marker === 'card_post_history_instructions') &&
              <EstimatedEditorTextarea label={t('libraries.fallback_text')}
                help={t('libraries.used_when_the_card_field_is_empty', { value: '{{original}}' })}
                options={{ omitBlank: true, visibleOnly: true }} maxLength={100_000} value={block.fallback ?? ''}
                onChange={event => update({ ...block, fallback: event.target.value })} />}
            {block.marker === 'messages' && <label className="checkbox messages-marker-option"><input type="checkbox" checked={block.allowDepthPrompt ?? false} onChange={event => update({ ...block, allowDepthPrompt: event.target.checked })} />{t("libraries.allow_character_depth_prompt_injection")}</label>}
            {block.marker === 'character' && <MarkerFieldSelection label={t("libraries.included_character_fields")} options={characterFields.map(field => ({ value: field, label: characterFieldLabel(field) }))} selected={block.fields ?? [...characterFields]} change={fields => update({ ...block, fields })} />}
          </>}
        </div>}
      </div>
    </div>
  </section>;
}

function MarkerFieldSelection<T extends string>({ label, options, selected, change }: { label: string; options: readonly { value: T; label: string }[]; selected: readonly T[]; change: (selected: T[]) => void }) {
  useLocale();
  return <fieldset className="marker-fields"><legend>{label}</legend><p className="small muted">{t("libraries.checked_fields_become_separate_messages_in_this")}</p><div className="marker-field-options">{options.map(option => <label className="checkbox" key={option.value}><input type="checkbox" checked={selected.includes(option.value)} onChange={event => change(options.filter(candidate => candidate.value === option.value ? event.target.checked : selected.includes(candidate.value)).map(candidate => candidate.value))} />{option.label}</label>)}</div></fieldset>;
}
