import { estimateCharacterTextTokens } from '../core/character-prompt.js';
import { modelText } from '../core/model-text.js';
import { estimatePromptTextTokens } from '../core/prompt.js';
import { countNonblankText } from '../core/tokens.js';
import type { LibrarySnapshot, WorkspaceLibrary } from '../shared/library.js';

export function libraryResponse(snapshot: LibrarySnapshot | WorkspaceLibrary) {
  const { prompts, characters, personas } = 'records' in snapshot ? snapshot.records : snapshot;
  if (prompts) {
    snapshot.promptTextTokens = Object.fromEntries(prompts.map(preset => [preset.id, estimatePromptTextTokens(preset)]));
  }
  if (characters || personas) {
    snapshot.participantTextTokens = Object.fromEntries([
      ...(characters ?? []).map(card => [card.id, estimateCharacterTextTokens(card)] as const),
      ...(personas ?? []).map(persona => [persona.id, countNonblankText(modelText(persona.name)) + countNonblankText(modelText(persona.description))] as const),
    ]);
  }
  return snapshot;
}
