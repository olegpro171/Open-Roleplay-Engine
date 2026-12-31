import { useId, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { characterFields, type CharacterField } from '../../../../shared/library';
import { t, useLocale } from '../../../localization/localization';
import { characterFieldLabel, markerLabel, shortMarkerLabel } from '../../../localization/localization-labels';
import { DisclosureSummary } from '../../../ui/DisclosureSummary';
import { openModal } from '../../../ui/dialogs/dialog-focus';
import { ModalDialog } from '../../../ui/dialogs/ModalDialog';
import { PickerHeading } from '../../../ui/dialogs/PickerParts';
import { canAddMarker, markerOccupied, type Marker, type MarkerPlacement, type MarkerSource } from './prompt-marker-coverage';
import type { MarkerActions } from './PromptMarkerTools';

function isField(marker: Marker): marker is CharacterField {
  return characterFields.some(field => field === marker);
}

function placementText({ marker, covered }: MarkerSource, { block, position }: MarkerPlacement) {
  const via = block.marker !== marker;
  // The Disabled heading covers a whole source. Mixed placements and fields need their own status.
  const disabled = !block.enabled && (covered || isField(marker));
  const name = block.name.trim();
  const heading = isField(marker) ? characterFieldLabel(marker) : shortMarkerLabel(marker);
  if (!via && !disabled && (!name || name === heading || name === markerLabel(marker))) {
    return t('marker_picker.position', { position });
  }
  const key = via ? (disabled ? 'marker_picker.disabled_via' : 'marker_picker.field_via')
    : (disabled ? 'marker_picker.disabled_at' : 'marker_picker.block');
  return t(key, { position, name: name || t('libraries.block_name') });
}

function EnableMarker({ placement, actions }: { placement: MarkerPlacement; actions: MarkerActions }) {
  return <button type="button" className="quiet marker-picker-enable" aria-label={t('libraries.enable_block', { value: placement.position })}
    onClick={() => actions.repair({ kind: 'enable', id: placement.block.id })}>
    {t('marker_picker.enable')}
  </button>;
}

function MarkerRow({ source, actions }: { source: MarkerSource; actions: MarkerActions }) {
  const labelId = useId();
  const { marker, placements } = source;
  const only = placements.length === 1 ? placements[0] : undefined;
  const add = canAddMarker(source);
  const jump = !add && only?.block.enabled;
  const another = placements.length > 0;
  return <section className="marker-picker-row" aria-label={markerLabel(marker)}>
    <div className="marker-picker-label">
      <strong id={labelId}>{isField(marker) ? characterFieldLabel(marker) : shortMarkerLabel(marker)}</strong>
      {placements.map(placement => {
        const description = `${labelId}-${placement.position}`;
        const caption = <span id={description}>{placementText(source, placement)}</span>;
        return <div className="marker-picker-meta" key={placement.block.id}>
          {jump ? caption : <button type="button" className="quiet marker-picker-go"
            aria-label={t('marker_picker.go', { position: placement.position })} aria-describedby={description}
            onClick={() => actions.goTo(placement.block.id)}>
            {caption}
          </button>}
          {!only && !placement.block.enabled && !markerOccupied(source) && <EnableMarker placement={placement} actions={actions} />}
        </div>;
      })}
    </div>
    <div className="marker-picker-actions">
      {jump && <button type="button" className="quiet marker-picker-go"
        aria-label={t('marker_picker.go', { position: only.position })} aria-describedby={`${labelId}-${only.position}`}
        onClick={() => actions.goTo(only.block.id)}>{t('marker_picker.jump')}</button>}
      {only && !only.block.enabled && <EnableMarker placement={only} actions={actions} />}
      {add && <button type="button" className="quiet marker-picker-add" disabled={actions.atLimit}
        aria-describedby={labelId}
        onClick={() => actions.repair({ kind: 'add', marker })}>
        {t(another ? 'marker_picker.add_another' : 'application_settings.add')}
      </button>}
    </div>
  </section>;
}

export function MarkerPicker({ sources, actions, close, opener }: {
  sources: MarkerSource[]; actions: MarkerActions; close: () => void; opener: HTMLButtonElement | null;
}) {
  useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useLayoutEffect(() => openModal(dialog.current, opener), [opener]);
  const main = sources.filter(source => !isField(source.marker));
  const fields = sources.filter(source => isField(source.marker));
  const used = fields.filter(source => source.covered).length;
  const groups = [
    { label: t('marker_picker.group_missing'), items: main.filter(source => !source.placements.length) },
    { label: t('marker_picker.group_disabled'), items: main.filter(source => source.placements.length && !source.covered), warning: true },
    { label: t('marker_picker.group_used'), items: main.filter(source => source.covered) },
  ];
  const row = (source: MarkerSource) => <MarkerRow key={source.marker} source={source} actions={actions} />;
  return createPortal(<ModalDialog ref={dialog} className="marker-picker picker-content" aria-labelledby={title} onDismiss={close}>
    <PickerHeading id={title} title={t('libraries.add_marker')} count={sources.length} close={close} closeLabel={t('reasoning.close')} />
    <div className="marker-picker-list">
      {groups.map(({ label, items, warning }, index) => items.length > 0 && <div key={index} className="marker-picker-group" role="group" aria-label={label}>
        <h3 className={warning ? 'marker-status-warning' : undefined}>{label}</h3>
        {items.map(row)}
      </div>)}
      <details className="marker-picker-fields" onToggle={event => {
        if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: 'nearest' });
      }}>
        <DisclosureSummary>
          <span>{t('marker_picker.fields')} <span className="muted">
            {used === fields.length ? fields.length : t('marker_picker.fields_used', { used, total: fields.length })}
          </span></span>
        </DisclosureSummary>
        {fields.map(row)}
      </details>
    </div>
  </ModalDialog>, document.body);
}
