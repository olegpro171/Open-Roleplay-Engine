import type { Turn, TurnInstruction } from '../shared/contracts.js';
import type { ContextPreset } from '../shared/context.js';
import { historyText } from './model-text.js';
import { countText } from './tokens.js';

type TurnProse = { user: string; assistant: string };

/** Read only as far back as the first whole turn that reaches the floor. */
export function tokenTailTurns(newestFirst: Iterable<TurnProse>, threshold: number): number {
  let total = 0, count = 0;
  for (const turn of newestFirst) {
    count++;
    total += countText(historyText(turn.user)) + countText(historyText(turn.assistant));
    if (total >= threshold) break;
  }
  return count;
}

function* newestCompleted(turns: Turn[]) {
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index];
    if (turn.complete) yield { user: turn.user.text, assistant: turn.assistant.text };
  }
}

export function minimumVerbatimTurns(preset: ContextPreset, turns: Turn[], instruction?: TurnInstruction): number {
  if (preset.minTailTokens !== undefined) return tokenTailTurns(newestCompleted(turns), preset.minTailTokens);
  return instruction?.kind === 'continuation' ? Math.max(preset.minTail, 1) : preset.minTail;
}
