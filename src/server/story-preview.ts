import { z } from 'zod';
import { continuationTarget } from '../core/continuation.js';
import type { LoreTrigger } from '../core/lorebook.js';
import { AppError } from '../core/errors.js';
import { isOpeningTurn } from '../core/opening.js';
import { assembleRequest, withDraftInput } from '../core/prompt.js';
import type { Store } from '../persistence/store.js';
import { generationIdentitySchema, revisionSchema, type RequestPreview, type TurnInstruction } from '../shared/contracts.js';
import { message } from '../shared/localization.js';
import { trimBoundaryNewlines } from '../shared/text.js';
import type { GenerationCoordinator } from './coordinator.js';
import { resolveRequestLore } from './lore-resolution.js';

export const previewInput = z.strictObject({
  revision: revisionSchema, text: z.string().max(100_000).optional(), continuationTurnId: generationIdentitySchema.optional(),
  opening: z.literal(true).optional(), inspection: z.boolean().optional(),
});
export const previewCommand = previewInput.extend({ detail: z.enum(['estimate', 'full']).default('full') });

export async function previewStory(store: Store, coordinator: GenerationCoordinator, id: string,
  input: z.infer<typeof previewInput>, signal: AbortSignal, forecast = false, trace?: Map<string, LoreTrigger>): Promise<RequestPreview> {
  if (input.text !== undefined) input.text = trimBoundaryNewlines(input.text);
  const snapshot = store.engineSnapshot(id);
  if (snapshot.revision !== input.revision) throw new AppError(409, 'revision_conflict', message("errors.the_chat_changed_refresh_the_preview"));
  if (!snapshot.connection) throw new AppError(422, 'connection_required', message("errors.save_a_connection_first"));
  let turnInstruction: TurnInstruction | undefined;
  if (input.opening) {
    if (snapshot.turns.length || input.text?.trim() || input.continuationTurnId) {
      throw new AppError(409, 'chat_not_empty', message('opening.empty_chat_required'));
    }
    turnInstruction = { kind: 'opening' };
  }
  if (input.continuationTurnId) {
    if (input.text?.trim()) throw new AppError(400, 'continuation_with_draft', message('continue.empty_composer_required'));
    continuationTarget(snapshot, input.continuationTurnId);
    turnInstruction = { kind: 'continuation', turnId: input.continuationTurnId };
  }
  let turns = snapshot.turns;
  if (!turnInstruction && input.text) {
    if (turns.at(-1)?.complete === false) throw new AppError(409, 'pending_turn', message("errors.resolve_the_pending_turn_before_previewing_a_new"));
    turns = withDraftInput(turns, input.text);
  }
  if (!turnInstruction && snapshot.turns.at(-1)?.complete === false && isOpeningTurn(snapshot.turns)) {
    turnInstruction = { kind: 'opening' };
  }
  const lore = await resolveRequestLore({ ...snapshot, turns, turnInstruction }, coordinator.loreRegex, signal, trace);
  store.checkRevision(input.revision, snapshot.id);
  const assembled = assembleRequest(snapshot.connection, snapshot.settings, turns, snapshot.sources, snapshot.context,
    { ...(input.inspection ? { validateLimits: false, allowStale: true } : {}), lore, turnInstruction });
  if (forecast) {
    const cacheForecast = coordinator.context.forecast({ ...snapshot, turns, turnInstruction, loreResolution: lore });
    return cacheForecast ? { ...assembled, cacheForecast } : assembled;
  }
  return assembled;
}
