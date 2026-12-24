import { message } from '../shared/localization.js';
import { diagnosticMessage } from '../shared/localization.js';
import { defaultPrompt, hasPromptMarker, type PromptSources } from '../shared/library.js';
import { cardInstructionFields, cardInstructionLabels, readCardInstruction, readCharacterDepthPrompt } from '../shared/card-instructions.js';
import type { PromptDiagnostic } from '../shared/prompt-diagnostics.js';
import { loreDestinationResolver, loreEntryLayout } from './lorebook.js';
import type { ChatSettings } from '../shared/contracts.js';
import { activeAutomaticGuidance } from '../shared/author-note.js';

/** Structural availability only: no keyword scanning, model calls or activation changes. */
export function promptDiagnostics(sources: PromptSources, settings: Partial<Pick<ChatSettings, 'authorNote' | 'character'>> = {}, hasPins = false): PromptDiagnostic[] {
  const { authorNote } = settings;
  const diagnostics: PromptDiagnostic[] = [];
  const preset = sources.prompt ?? defaultPrompt;
  const promptId = sources.prompt?.id ?? 'default';
  const card = sources.character;
  if ((authorNote?.prompt.trim() || activeAutomaticGuidance(authorNote).trim()) && !hasPromptMarker(preset, 'messages')) {
    diagnostics.push({ code: 'author_note_messages_missing', target: 'prompts', itemId: promptId,
      ...diagnosticMessage(message('author_note.messages_missing')) });
  }
  if (hasPins && (!sources.prompt || !hasPromptMarker(sources.prompt, 'pinned_messages'))) {
    diagnostics.push({ code: 'pinned_messages_missing', target: 'prompts', itemId: promptId,
      ...diagnosticMessage(message('pins.marker_missing')) });
  }
  if (card) {
    for (const field of cardInstructionFields) {
      const value = readCardInstruction(card, field);
      if (!value.success) diagnostics.push({ code: `invalid_${field}`, target: 'characters', itemId: card.id, ...diagnosticMessage(message("interface.is_invalid_edit_the_character_to_clear_or", { value: String(cardInstructionLabels[field]) })) });
      if ((!value.success || value.data.trim()) && !hasPromptMarker(preset, field === 'system_prompt' ? 'card_system_prompt' : 'card_post_history_instructions')) {
        diagnostics.push({ code: `disabled_${field}`, target: 'prompts', itemId: promptId, ...diagnosticMessage(message("interface.this_character_s_will_not_be_sent_enable", { value: String(field === 'system_prompt' ? 'system prompt' : 'post-history instructions'), value2: String(cardInstructionLabels[field]) })) });
      }
    }
    const note = readCharacterDepthPrompt(card);
    if (!note.success) diagnostics.push({ code: 'invalid_depth_prompt', target: 'characters', itemId: card.id, ...diagnosticMessage(message("interface.this_character_s_depth_note_has_invalid_settings")) });
    const messages = preset.blocks.find(block => block.enabled && block.kind === 'marker' && block.marker === 'messages');
    if ((!note.success || note.data.prompt.trim()) && (messages?.kind !== 'marker' || !messages.allowDepthPrompt)) {
      diagnostics.push({ code: 'disabled_depth_prompt', target: 'prompts', itemId: promptId, ...diagnosticMessage(message(messages ? 'diagnostics.depth_note_permission' : 'diagnostics.depth_note_messages')) });
    }
  }
  if (sources.lorebook) {
    const destination = loreDestinationResolver(sources, settings.character, settings.authorNote);
    const unavailable = sources.lorebook.entries.filter(entry => {
      if (!entry.enabled) return false;
      const layout = loreEntryLayout(entry, destination);
      return Boolean(layout.parsed.text.trim()) && !layout.destination;
    });
    if (unavailable.length) diagnostics.push({ code: 'unavailable_lore_destinations', target: 'lorebooks', itemId: sources.lorebook.id,
      ...diagnosticMessage(message("diagnostics.unavailable_lore", { count: unavailable.length, entries: unavailable.slice(0, 3).map(entry => entry.name || entry.id).join(', ') + (unavailable.length > 3 ? ', …' : '') })),
    });
  }
  return diagnostics;
}
