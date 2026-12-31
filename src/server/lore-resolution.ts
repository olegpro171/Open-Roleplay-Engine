import { requestInputLimit } from '../shared/memory-mode.js';
import type { EngineSnapshot } from '../shared/contracts.js';
import { hasPromptMarker } from '../shared/library.js';
import type { LoreResolution } from '../shared/lorebook.js';
import { trimBoundaryNewlines } from '../shared/text.js';
import { resolveLore, type LoreTrigger } from '../core/lorebook.js';
import { assembleRequest, withDraftInput } from '../core/prompt.js';
import type { LoreRegexPool } from './lore-regex.js';
import { loreCompatibility } from '../core/lorebook-formats.js';

export async function resolveRequestLore(snapshot: EngineSnapshot, pool: LoreRegexPool, signal?: AbortSignal, trace?: Map<string, LoreTrigger>): Promise<LoreResolution | null> {
  trace?.clear();
  const book = snapshot.sources.lorebook;
  if (!book || !snapshot.connection) return null;
  const instruction = snapshot.turnInstruction;
  const draft = instruction?.kind === 'impersonate' ? trimBoundaryNewlines(instruction.draft) : '';
  const scanTurns = draft ? withDraftInput(snapshot.turns, draft) : snapshot.turns;
  const input = { book, turns: scanTurns, sources: snapshot.sources, legacyDescription: snapshot.settings.character, authorNote: snapshot.settings.authorNote, state: snapshot.loreState ?? { epoch: 0, entries: {} } };
  const matchRegex = pool.matcher(signal);
  const first = await resolveLore(input, matchRegex, trace);
  const request = assembleRequest(snapshot.connection, snapshot.settings, snapshot.turns, snapshot.sources, snapshot.context,
    { validateLimits: false, allowStale: true, lore: first, turnInstruction: snapshot.turnInstruction });
  const { limit: ceiling } = requestInputLimit(request.budget);
  const included = new Set(request.history?.verbatimTurnIds);
  const trimmed = !hasPromptMarker(snapshot.sources.prompt, 'summary') && hasPromptMarker(snapshot.sources.prompt, 'messages') && snapshot.turns.some(turn => turn.complete && !included.has(turn.id));
  const pressure = request.budget.inputTokens > ceiling || trimmed;
  if (pressure) trace?.clear();
  const final = pressure ? await resolveLore({ ...input, pressure: true }, matchRegex, trace) : first;
  return { ...final, diagnostics: [...loreCompatibility(book), ...final.diagnostics] };
}
