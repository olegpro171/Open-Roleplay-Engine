import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { characterFields, singlePromptMarkers, type CharacterField } from '../../../../shared/library';
import type { MessageKey } from '../../../../shared/localization';
import { openModal } from '../../../ui/dialogs/dialog-focus';
import { Icon } from '../../../ui/Icon';
import { t, useLocale } from '../../../localization/localization';
import { characterFieldLabel, markerLabel } from '../../../localization/localization-labels';
import { ModalDialog } from '../../../ui/dialogs/ModalDialog';
import { markerOccupied, type Marker, type MarkerPlacement, type MarkerSource } from './prompt-marker-coverage';
import { WarningDetails } from '../../../ui/dialogs/WarningDialog';

export type MarkerRepair = { kind: 'add'; marker: Marker; fields?: CharacterField[] } | { kind: 'enable'; id: string };
type Actions = {
  repair: (command: MarkerRepair) => void;
  goTo: (id: string) => void;
  atLimit: boolean;
};

const warningKeys: Partial<Record<Marker, MessageKey>> = {
  summary: 'warnings.noSummary',
  messages: 'warnings.noMessages',
  persona: 'warnings.noPersona',
  pinned_messages: 'marker_picker.no_pins',
  card_system_prompt: 'marker_picker.no_card_system',
  card_post_history_instructions: 'marker_picker.no_card_post',
};

function markerPlacementLabel(source: Marker, { block, position }: MarkerPlacement) {
  const name = block.name.trim() || t('libraries.block_name');
  if (block.marker !== source) {
    return t(block.enabled ? 'marker_picker.via' : 'marker_picker.disabled_via', { position, name });
  }
  return t(block.enabled ? 'marker_picker.enabled_at' : 'marker_picker.disabled_at', { position, name });
}

export function MarkerOptionDescription({ source, currentBlockId }: { source: MarkerSource; currentBlockId?: string }) {
  const placements = source.covered ? source.placements.filter(({ block }) => block.enabled) : source.placements;
  if (!placements.length) return <span className="marker-status-warning">{t('marker_picker.missing')}</span>;
  return <span className={source.covered ? undefined : 'marker-status-warning'}>{placements.map((placement, index) => {
    const label = markerPlacementLabel(source.marker, placement);
    return <Fragment key={placement.block.id}>{index > 0 && ', '}{placement.block.id === currentBlockId
      ? t('marker_picker.this_block', { placement: label }) : label}</Fragment>;
  })}</span>;
}

function PlacementActions({ placement, source, showWarning, canEnable, actions }: {
  placement: MarkerPlacement; source: Marker; showWarning: boolean; canEnable: boolean; actions: Actions;
}) {
  return <div className="marker-placement">
    <span className={showWarning ? 'marker-status-warning' : undefined}>{markerPlacementLabel(source, placement)}</span>
    <div>
      <button type="button" className="quiet" onClick={() => actions.goTo(placement.block.id)}>
        {t('marker_picker.go', { position: placement.position })}
      </button>
      {canEnable && <button type="button" className="quiet"
        onClick={() => actions.repair({ kind: 'enable', id: placement.block.id })}>{t('marker_picker.enable')}</button>}
    </div>
  </div>;
}

function SourceRow({ source, actions, explanation }: {
  source: MarkerSource; actions: Actions; explanation?: string;
}) {
  const { marker, placements } = source;
  const canAdd = !placements.length || !singlePromptMarkers.has(marker);
  return <section className="marker-source" aria-label={markerLabel(marker)}>
    <div className="marker-source-heading"><strong>{markerLabel(marker)}</strong>
      {(canAdd || !explanation) && <button type="button" className="quiet" disabled={!canAdd || actions.atLimit} onClick={() => actions.repair({ kind: 'add', marker })}>
        <Icon name="Plus" />{t(canAdd && placements.length ? 'marker_picker.add_another' : 'application_settings.add')}
      </button>}
    </div>
    {explanation && <p>{explanation}</p>}
    {!placements.length && !explanation && <small className="marker-status-warning">{t('marker_picker.missing')}</small>}
    {placements.map(placement => <PlacementActions key={placement.block.id} placement={placement} source={marker} showWarning={!source.covered}
      canEnable={!placement.block.enabled && !markerOccupied(source)} actions={actions} />)}
  </section>;
}

function MarkerPicker({ sources, actions, close, opener }: {
  sources: MarkerSource[]; actions: Actions; close: () => void; opener: HTMLButtonElement | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useLayoutEffect(() => openModal(dialog.current, opener), [opener]);
  return createPortal(<ModalDialog ref={dialog} className="marker-picker" aria-labelledby={title} onDismiss={close}>
    <header><h2 id={title}>{t('libraries.add_marker')}</h2>
      <button type="button" className="quiet" aria-label={t('reasoning.close')} onClick={close}><Icon name="Close" /></button>
    </header>
    <div className="marker-picker-list">{[...sources].sort((a, b) => Number(a.covered) - Number(b.covered)).map(source =>
      <SourceRow key={source.marker} source={source} actions={actions} />)}</div>
  </ModalDialog>, document.body);
}

export function PromptMarkerTools({ sources, main, repair, goTo, atLimit }: {
  sources: MarkerSource[]; main: boolean; repair: (command: MarkerRepair) => string | undefined; goTo: (id: string) => void; atLimit: boolean;
}) {
  useLocale();
  const [pickerOpen, setPickerOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const review = useRef<HTMLUListElement>(null);
  function sourceActions(close: () => void, reviewing = false): Actions {
    return {
      atLimit,
      goTo(id) { close(); goTo(id); },
      repair(command) {
        // Commit first so the next focus target reflects all of the sources this repair covers.
        const id = flushSync(() => repair(command));
        if (!id) return;
        const remaining = reviewing && review.current?.querySelector<HTMLButtonElement>('button:enabled');
        if (remaining) {
          if (!review.current?.contains(document.activeElement)) remaining.focus();
          return;
        }
        close();
        goTo(id);
      },
    };
  }
  const warnings = sources.flatMap(source => {
    const key = warningKeys[source.marker];
    return source.covered || !key ? [] : [{ source, message: t(key) }];
  });
  const missingFields = characterFields.filter(field => !sources.some(source => source.marker === field && source.covered));
  const character = sources.find(source => source.marker === 'character');
  const disabledFields = sources.flatMap(source => missingFields.some(field => field === source.marker)
    ? source.placements.filter(({ block }) => block.marker === source.marker) : []);
  const count = warnings.length + Number(missingFields.length > 0);
  return <>
    {main && <button type="button" className="quiet" aria-label={t('libraries.add_marker')} ref={trigger}
      aria-haspopup="dialog" onClick={() => setPickerOpen(true)}><Icon name="Plus" />{t('libraries.marker')}</button>}
    {pickerOpen && <MarkerPicker sources={sources} actions={sourceActions(() => setPickerOpen(false))} close={() => setPickerOpen(false)} opener={trigger.current} />}
    {count > 0 && <WarningDetails quiet label={t('counts.warnings', { count })}>{close => {
      const actions = sourceActions(close, true);
      return <ul ref={review} className="marker-warning-list">
        {warnings.map(({ source, message }) => <li key={source.marker}>
          <SourceRow source={source} actions={actions} explanation={message} />
        </li>)}
        {missingFields.length > 0 && <li><p>{t('marker_picker.fields_missing', { fields: missingFields.map(characterFieldLabel).join(', ') })}</p>
          {[...(character?.placements ?? []), ...disabledFields].map(placement => <PlacementActions key={placement.block.id}
            placement={placement} source={placement.block.marker} showWarning={!placement.block.enabled}
            canEnable={!placement.block.enabled && (placement.block.marker !== 'character' ||
              (placement.block.fields ?? characterFields).some(field => missingFields.includes(field)))} actions={actions} />)}
          <button type="button" className="quiet" disabled={actions.atLimit}
            onClick={() => actions.repair({ kind: 'add', marker: 'character', fields: missingFields })}>{t('marker_picker.add_fields')}</button>
        </li>}
      </ul>;
    }}
    </WarningDetails>}
  </>;
}
