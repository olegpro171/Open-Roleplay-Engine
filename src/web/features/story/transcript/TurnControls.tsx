import { storyShortcutProps, useStoryCommands } from '../../../platform/input/story-shortcuts';
import { RegenerationDialog, type RegenerationDialogOptions } from '../generation/RegenerationDialog';
import { useRef, useState, type RefObject } from 'react';
import { t, useLocale } from '../../../localization/localization';
import type { TranscriptTurn } from '../../../../shared/transcript';
import { ActionMenu } from '../../../ui/controls/ActionMenu';
import { Icon } from '../../../ui/Icon';
import { ReasoningDialog, type ReasoningProps } from './Reasoning';
import { ResponseVariants } from './ResponseVariants';
import { useTurnLayout } from './useTurnLayout';
import { TurnActionButton } from './TurnActionButton';

export function TurnControls({ latest, turn, revision, transcriptFrame, locked, editing, inputVisible, action, regenerateShortcut, continuing, reasoning, select, edit, remove, fork, pin, write, attachInput, attachResponse }: {
  latest: boolean;
  turn: TranscriptTurn;
  revision: number;
  transcriptFrame: RefObject<HTMLDivElement | null>;
  locked: boolean;
  editing: boolean;
  inputVisible: boolean;
  attachInput?: (files: File[]) => void;
  attachResponse?: (files: File[]) => void;
  action: { kind: 'regenerate' | 'cancel'; disabled: boolean; run: () => void;
    options?: RegenerationDialogOptions } | null;
  regenerateShortcut?: 'regenerate';
  continuing: boolean;
  reasoning: ReasoningProps | null;
  select: (id: string) => Promise<boolean>;
  edit: (part: 'user' | 'assistant') => void;
  remove: () => void;
  write?: () => void;
  pin?: { disabled: boolean; toggle: () => void };
  fork?: { disabled: boolean; open: () => void };
}) {
  useLocale();
  const picker = useRef<HTMLInputElement>(null);
  const picked = useRef<((files: File[]) => void) | undefined>(undefined);
  function choose(attach: typeof picked.current) {
    // Capture the selected response and revisions before the picker opens.
    picked.current = attach;
    picker.current?.click();
  }
  const [optionsOpen, setOptionsOpen] = useState(false);
  if (optionsOpen && !action?.options) setOptionsOpen(false);
  const [inspectedGeneration, setInspectedGeneration] = useState<string | null>(null);
  // A later switch back to the old response must not reopen its inspector.
  if (inspectedGeneration !== null && inspectedGeneration !== reasoning?.generationId) {
    setInspectedGeneration(null);
  }
  const regenerate = action?.kind === 'regenerate' && !action.disabled ? action.run : undefined;
  const guided = action?.options && regenerate ? () => setOptionsOpen(true) : undefined;
  const input = inputVisible && !locked && !editing ? () => edit('user') : undefined;
  const response = turn.complete && !locked && !editing ? () => edit('assistant') : undefined;
  useStoryCommands(latest, { regenerate: regenerateShortcut && regenerate, guided, input, response, remove: locked ? undefined : remove }, 'turn');
  const { controls, labels, pinInMenu } = useTurnLayout({
    hasAction: Boolean(action), hasInput: inputVisible, hasPin: Boolean(pin),
  });
  const pinLabel = t(turn.pinned ? 'pins.unpin' : 'pins.pin');
  return <div ref={controls} className="turn-controls" data-labels={labels} role="group" aria-label={t("turn_controls.turn_controls")}>
    <ResponseVariants turn={turn} locked={locked || editing} select={select}
      generatingVersion={action?.kind === 'cancel' && !continuing}
      regenerate={regenerate} regenerateShortcut={regenerateShortcut} />
    <div className="turn-actions">
      {action && <TurnActionButton {...storyShortcutProps(action.kind === 'cancel' ? 'cancel' : action.options ? 'guided' : regenerateShortcut)} action={action.kind} disabled={action.disabled} aria-haspopup={action.options ? 'dialog' : undefined}
        label={t(action.options ? 'regenerate.options' : action.kind === 'cancel' ? 'character_import.cancel' : 'turn_controls.regenerate')}
        onClick={action.options ? guided : action.run} />}
      {inputVisible && <TurnActionButton {...storyShortcutProps(latest ? 'input' : undefined)} action="input" label={t("turn_controls.edit_input")} disabled={!input} onClick={input} />}
      <TurnActionButton {...storyShortcutProps(latest ? 'response' : undefined)} action="response" label={t("turn_controls.edit_response")} disabled={!response} onClick={response} />
      {pin && !pinInMenu && <TurnActionButton action={turn.pinned ? 'unpin' : 'pin'} label={pinLabel}
        disabled={locked || editing || pin.disabled} onClick={pin.toggle} />}
      <ActionMenu label={t('turn_controls.more_actions')} disabled={locked && !reasoning} revision={revision} focusMode="panel"
        bottomBoundaryRef={transcriptFrame}>
        {reasoning && <button type="button" className="secondary" role="menuitem" tabIndex={-1} aria-haspopup="dialog"
          onClick={() => setInspectedGeneration(reasoning.generationId)}><Icon name="LightBulb" />{t('reasoning.show_reasoning')}</button>}
        {pin && pinInMenu && <button type="button" className="secondary" role="menuitem" tabIndex={-1}
          disabled={locked || editing || pin.disabled} onClick={pin.toggle}><Icon name={turn.pinned ? 'Bookmark' : 'BookmarkOutline'} />{pinLabel}</button>}
        {fork && <button type="button" className="secondary" role="menuitem" tabIndex={-1} aria-haspopup="dialog"
          disabled={locked || editing || fork.disabled} onClick={fork.open}><Icon name="GitBranch" />{t('branches.fork')}</button>}
        <button type="button" className="secondary" role="menuitem" tabIndex={-1} aria-haspopup="dialog"
          disabled={!write} onClick={write}><Icon name="Plus" />{t(turn.complete ? 'manual.variant' : 'manual.pending')}</button>
        {inputVisible && <button type="button" className="secondary" role="menuitem" tabIndex={-1}
          disabled={!attachInput} onClick={() => choose(attachInput)}><Icon name="Import" />{t('turn_controls.attach_input')}</button>}
        {turn.complete && <button type="button" className="secondary" role="menuitem" tabIndex={-1}
          disabled={!attachResponse} onClick={() => choose(attachResponse)}><Icon name="Import" />{t('turn_controls.attach_response')}</button>}
        <button {...storyShortcutProps(latest ? 'remove' : undefined)} type="button" className="secondary turn-action-delete" role="menuitem" tabIndex={-1} aria-haspopup="dialog"
          disabled={locked} onClick={remove}><Icon name="TrashOutline" />{t('app.delete_turn_2')}</button>
      </ActionMenu>
    </div>
    <input ref={picker} type="file" hidden multiple accept="image/png,image/jpeg,image/webp" aria-label={t('pictures.choose_picture')}
      onChange={event => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        if (attachInput || attachResponse) picked.current?.(files);
        picked.current = undefined;
      }} />
    {optionsOpen && action?.options && <RegenerationDialog {...action.options} disabled={action.disabled} close={() => setOptionsOpen(false)} />}
    {reasoning && inspectedGeneration === reasoning.generationId &&
      <ReasoningDialog {...reasoning} close={() => setInspectedGeneration(null)} />}
  </div>;
}
