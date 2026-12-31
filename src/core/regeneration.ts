import { minimumVerbatimTurns } from './memory-tail.js';
import { message } from '../shared/localization.js';
import { defaultRegenerationInstructions } from '../shared/default-prompt.js';
import { hasPromptMarker, type PromptPreset } from '../shared/library.js';
import { modelText } from './model-text.js';
import { expandActionMacros, replaceNameMacros } from './names.js';
import { isOpeningTurn } from './opening.js';
import type { EngineSnapshot, RegenerationInstruction, RegenerationOptions } from '../shared/contracts.js';
import { refKey } from '../shared/context.js';
import { AppError } from './errors.js';
import { summaryDependencies } from './context-corrections.js';

/** A request-local endpoint. The stored turn remains complete throughout. */
export function regenerationView(snapshot: EngineSnapshot, { guidance = '', includePreviousSwipes = true }: RegenerationOptions = {}): EngineSnapshot {
  const target = snapshot.turns.at(-1);
  if (!target?.complete) throw new AppError(409, 'no_completed_turn', message("errors.only_the_latest_completed_turn_can_be_regenerated"));
  const turns = snapshot.turns.map(turn => turn.id === target.id
    ? { ...turn, complete: false, assistant: { ...turn.assistant, text: '' } } : turn);
  const earlier = new Set(turns.slice(0, -1).map(turn => turn.id));
  const nodes = new Map(snapshot.context.summaries.map(node => [refKey(node), node]));
  const checked = new Map<string, boolean>();
  const visiting = new Set<string>();
  const safe = (key: string): boolean => {
    const known = checked.get(key);
    if (known !== undefined) return known;
    const node = nodes.get(key);
    if (!node || visiting.has(key)) return false;
    visiting.add(key);
    const valid = node.turns.every(source => earlier.has(source.turnId)) && summaryDependencies(node).every(ref => safe(refKey(ref)));
    visiting.delete(key);
    checked.set(key, valid);
    return valid;
  };
  const summaries = snapshot.context.summaries.filter(node => safe(refKey(node)));
  // Use the safe whole-summary prefix for the initial request estimate.
  // Triggered preparation replays from the originals in this view.
  const selected = [];
  const archivedTurnIds: string[] = [];
  // Summary-only prompts cannot return a safe summary's turns to Messages.
  const minimum = snapshot.context.preset && hasPromptMarker(snapshot.sources.prompt, 'messages')
    ? minimumVerbatimTurns(snapshot.context.preset, turns) : 0;
  for (const ref of snapshot.context.selected) {
    const node = nodes.get(refKey(ref));
    if (!node || !safe(refKey(ref))) break;
    if (earlier.size - archivedTurnIds.length - node.turns.length < minimum) break;
    selected.push(ref);
    archivedTurnIds.push(...node.turns.map(source => source.turnId));
  }
  const turnInstruction: RegenerationInstruction = { kind: 'regeneration', opening: isOpeningTurn(snapshot.turns),
    alternatives: includePreviousSwipes ? target.variants?.map(variant => variant.text) ?? [target.assistant.text] : undefined, guidance };
  return { ...snapshot, turns, turnInstruction, context: { ...snapshot.context, summaries, selected, archivedTurnIds },
    // Regeneration is a history replacement. Resolve matching from its input,
    // with fresh prior-match state, rather than counting the old response twice.
    loreState: { epoch: snapshot.loreState?.epoch ?? 0, entries: {} } };
}

export function regenerationMessage(instruction: RegenerationInstruction, custom: PromptPreset['regenerationInstructions'], user: string, char: string): string {
  const framing = (key: 'before' | 'after') => {
    const text = modelText(replaceNameMacros(custom?.[key] ?? '', user, char));
    return text.trim() ? text : defaultRegenerationInstructions[key];
  };
  const sections: string[] = [];
  if (instruction.alternatives) {
    const alternatives = instruction.alternatives.map(modelText).filter(text => text.trim());
    if (alternatives.length) sections.push(framing('before'));
    for (const [index, text] of alternatives.entries()) sections.push(`${index + 1}. ${text}`);
    sections.push(framing('after'));
  }
  const guidance = modelText(instruction.guidance);
  if (guidance.trim()) {
    const expand = (template: string) => modelText(expandActionMacros(template, /{{\s*(guidance|user|char)\s*}}/gi,
      { guidance, user, char }, message('regenerate.instruction_length')));
    const text = expand(custom?.guidance ?? '');
    sections.push(text.trim() ? text : expand(defaultRegenerationInstructions.guidance));
  }
  return sections.join('\n\n');
}
