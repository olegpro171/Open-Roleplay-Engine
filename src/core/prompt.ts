import { activeMemoryMode } from '../shared/memory-mode.js';
import { activeAutomaticGuidance } from '../shared/author-note.js';
import { chatCompletionRequest } from './chat-completion.js';
import { message, promptLabel } from '../shared/localization.js';
import type { ChatSettings, Connection, Message, PromptEntry, RequestPreview, Turn, TurnInstruction } from '../shared/contracts.js';
import { AppError } from './errors.js';
import { hasPromptMarker, promptSchema, promptWarningMessages, type PromptBlock, type PromptPreset, type PromptSources } from '../shared/library.js';
import { emptyContextState, type ContextState, type SummaryNode } from '../shared/context.js';
import { selectedContext, sourceOf } from './context.js';
import { countInput, countText, messageFramingTokens } from './tokens.js';
import { replaceNameMacros } from './names.js';
import { atAuthorNote, type LoreOutcome, type LorePlacement, type LoreResolution } from '../shared/lorebook.js';
import { characterParts, characterProfile, personaProfile } from './character-prompt.js';
import { readCharacterDepthPrompt } from '../shared/card-instructions.js';
import { resolveCardInstruction } from './card-instructions.js';
import { injectHistory } from './history-injections.js';
import { historyText, modelText } from './model-text.js';
import { inlineSettingsPrompt } from './inline-prompt.js';
import { fitsInputTarget, type InputOvershoot } from './input-target.js';
import { pinnedBlock } from './pinned-turns.js';
import { defaultContinuationInstruction, defaultOpeningInstruction } from '../shared/default-prompt.js';
import { impersonationInstruction } from './impersonation.js';
import { regenerationMessage } from './regeneration.js';
import { requireOpeningMessages } from './opening.js';
export { replaceNameMacros } from './names.js';

export function estimateInputTokens(messages: Message[]): number {
  return countInput(messages).inputTokens;
}

export function estimatePromptTextTokens({ blocks }: PromptPreset): number {
  let tokens = 0;
  for (const block of blocks) {
    if (block.enabled && block.kind === 'text') tokens += countText(modelText(block.text));
  }
  return tokens;
}

/** Represent unsent composer input for a request-local preview or lore scan. */
export function withDraftInput(turns: Turn[], text: string): Turn[] {
  return [...turns, {
    id: 'draft', position: (turns.at(-1)?.position ?? 0) + 1, complete: false,
    user: { id: 'draft-user', revision: 0, text }, assistant: { id: 'draft-assistant', revision: 0, text: '' },
  }];
}

export function summaryRangeHeader(level: number, first?: number, last?: number): string {
  return `[Memory L${level}, turns ${first ?? '?'}–${last ?? '?'}]`;
}

export function summaryHeader(node: SummaryNode, positions: ReadonlyMap<string, number>): string {
  return summaryRangeHeader(node.level, positions.get(node.turns[0]?.turnId), positions.get(node.turns.at(-1)?.turnId ?? ''));
}

export function summaryText(node: SummaryNode, positions: ReadonlyMap<string, number>): string {
  return `${summaryHeader(node, positions)}\n${modelText(node.text)}`;
}

export const summarySeparator = '\n\n';

function historyMessages(turn: Turn): Message[] {
  const user = historyText(turn.user.text);
  const assistant = turn.complete ? historyText(turn.assistant.text) : '';
  const messages: Message[] = [];
  if (user) messages.push({ role: 'user', content: user });
  if (assistant) messages.push({ role: 'assistant', content: assistant });
  return messages;
}

const impersonatePlaceholder = { role: 'user', content: '.' } as const;
const placeholderLabel = 'impersonate.user_placeholder';
const placeholderTokens = messageFramingTokens('user') + countText(impersonatePlaceholder.content);
const isUserMessage = (part: Message) => part.role === 'user';

function historyInputTokens(parts: Message[]): number {
  return parts.reduce((sum, part) => sum + countText(part.content) + messageFramingTokens(part.role), 0);
}

/** Budget components for comparing managed selections without assembling every candidate. */
export function managedInputCosts(connection: Connection, settings: ChatSettings, turns: Turn[], sources: PromptSources, lore?: LoreResolution | null, turnInstruction?: TurnInstruction) {
  const preset = sources.prompt ?? inlineSettingsPrompt(settings.instructions);
  const summaryBlock = preset.blocks.find(block => block.enabled && block.kind === 'marker' && block.marker === 'summary');
  const required = assembleRequest(connection, settings, turns, sources, emptyContextState(),
    { validateLimits: false, lore, measureVerbatim: [], turnInstruction });
  let needsPlaceholder = required.layout?.some(entry => entry.labelMessage?.key === placeholderLabel) ?? false;
  let input = required.budget.inputTokens - (needsPlaceholder ? placeholderTokens : 0);
  const tailInput = Array<number>(turns.length + 1);
  const hasMessages = hasPromptMarker(preset, 'messages');
  for (let cutoff = turns.length; cutoff >= 0; cutoff--) {
    if (hasMessages && cutoff < turns.length) {
      const parts = historyMessages(turns[cutoff]);
      input += historyInputTokens(parts);
      if (needsPlaceholder && parts.some(isUserMessage)) needsPlaceholder = false;
    }
    // A nonzero managed cutoff has a summary covering the archived prefix.
    const userSummary = cutoff > 0 && summaryBlock?.role === 'user';
    tailInput[cutoff] = input + (needsPlaceholder && !userSummary ? placeholderTokens : 0);
  }
  return { tailInput, summaryFrame: summaryBlock ? messageFramingTokens(summaryBlock.role) : 0,
    budget: required.budget, hasPins: required.layout?.some(entry => entry.kind === 'pinned') };
}

type Entry = Omit<PromptEntry, 'messageIndex' | 'tokens'> & { message: Message };

function loreEntry(entry: LoreOutcome, group?: PromptEntry['group']): Entry {
  return {
    message: { role: entry.destination?.role ?? 'system', content: modelText(entry.text) },
    kind: 'lore', ...promptLabel(message('prompt_peek.lore_2', { name: entry.name })), ...(group && { group }),
  };
}

function characterEntries(block: PromptBlock, parts: ReturnType<typeof characterParts>, blockLore: LoreOutcome[]): Entry[] {
  const entries: Entry[] = [];
  const group = block.kind === 'marker' && block.marker === 'character' ? { id: block.id, label: block.name } : undefined;
  const segment: typeof parts = [];
  const flushProfile = () => {
    if (!segment.length) return;
    const label = group && segment.length === 1 ? promptLabel(message(`labels.characterField.${segment[0].field}`)) : { label: block.name };
    entries.push({ message: { role: block.role, content: characterProfile(segment) }, kind: 'character', ...label, ...(group && { group }) });
    segment.length = 0;
  };
  const insertLore = (placement: LorePlacement) => {
    for (const entry of blockLore) {
      if (entry.destination?.placement !== placement) continue;
      flushProfile();
      entries.push(loreEntry(entry, placement === 'before_char' || placement === 'after_char' ? undefined : group));
    }
  };
  insertLore('before_char');
  for (const part of parts) {
    if (part.field === 'description') insertLore('before_desc');
    segment.push(part);
    if (part.field === 'description') insertLore('after_desc');
    if (part.field === 'personality' || part.field === 'scenario') insertLore(part.field);
  }
  flushProfile();
  insertLore('after_char');
  return entries;
}

type AssemblyOptions = {
  validateLimits?: boolean;
  allowStale?: boolean;
  lore?: LoreResolution | null;
  overshoot?: InputOvershoot;
  turnInstruction?: TurnInstruction;
  // Change only Messages when measuring a managed tail. Pins still use the full transcript.
  measureVerbatim?: Turn[];
};

export function assembleRequest(connection: Connection, settings: ChatSettings, turns: Turn[], sources?: PromptSources, context?: ContextState, options: AssemblyOptions = {}): RequestPreview {
  // Saved presets are authoritative; legacy inline settings retain their own layout.
  const preset = sources?.prompt ? promptSchema.parse({
    name: sources.prompt.name, blocks: sources.prompt.blocks,
    continuationInstruction: sources.prompt.continuationInstruction, openingInstruction: sources.prompt.openingInstruction, impersonateInstruction: sources.prompt.impersonateInstruction,
    includeImpersonateInstruction: sources.prompt.includeImpersonateInstruction, regenerationInstructions: sources.prompt.regenerationInstructions,
  }) : inlineSettingsPrompt(settings.instructions);
  const summariesEnabled = hasPromptMarker(preset, 'summary');
  const mode = activeMemoryMode(settings.memoryMode, summariesEnabled, Boolean(settings.contextPresetId));
  const resolved = summariesEnabled && context ? selectedContext(turns, context, options.allowStale) : { summaries: [], verbatim: turns };
  const positions = new Map(turns.map((turn, index) => [turn.id, index + 1]));
  const summary = resolved.summaries.map(node => summaryText(node, positions)).join(summarySeparator);
  let entries: Entry[] = [];
  const warningMessages = promptWarningMessages(preset);
  let historyIndex: number | null = null;
  const card = sources?.character;
  const resolve = (text: string) => modelText(replaceNameMacros(text, sources?.persona?.name ?? 'You', card?.name ?? 'Character'));
  const messagesBlock = preset.blocks.find(block => block.enabled && block.kind === 'marker' && block.marker === 'messages');
  const instruction = options.turnInstruction;
  const continuationTurnId = instruction?.kind === 'continuation' ? instruction.turnId : undefined;
  // Regenerate's action follows all depth insertions. An opening cue still anchors depth as a user input.
  const regenerationText = instruction?.kind === 'regeneration' && messagesBlock
    ? regenerationMessage(instruction, preset.regenerationInstructions, sources?.persona?.name ?? 'You', card?.name ?? 'Character') : '';
  const regeneration: Entry | null = regenerationText ? {
    message: { role: 'user', content: regenerationText },
    kind: 'prompt', ...promptLabel(message('regenerate.instruction')),
  } : null;
  let nextInput: Entry | null = null;
  if (instruction?.kind === 'impersonate') {
    if (preset.includeImpersonateInstruction !== false) {
      const content = impersonationInstruction(preset.impersonateInstruction, instruction.draft, sources?.persona?.name ?? 'You', card?.name ?? 'Character');
      nextInput = { message: { role: 'system', content }, kind: 'prompt', ...promptLabel(message('impersonate.instruction')) };
    }
  } else if (instruction && (instruction.kind !== 'regeneration' || instruction.opening)) {
    const opening = instruction.kind !== 'continuation';
    if (opening) requireOpeningMessages(preset);
    else if (!messagesBlock) throw new AppError(422, 'continuation_unavailable', message('continue.messages_required'));
    const custom = resolve((opening ? preset.openingInstruction : preset.continuationInstruction) ?? '');
    const fallback = opening ? defaultOpeningInstruction : defaultContinuationInstruction;
    nextInput = {
      message: { role: 'user', content: custom.trim() ? custom : resolve(fallback) },
      kind: opening ? 'opening' : 'continuation', ...promptLabel(message(opening ? 'opening.instruction' : 'continue.instruction')),
    };
  }
  const authorNote = settings.authorNote;
  const guideText = modelText(activeAutomaticGuidance(authorNote));
  if ((authorNote?.prompt.trim() || guideText.trim()) && !messagesBlock) {
    warningMessages.push(message('author_note.messages_missing'));
  }
  if (!hasPromptMarker(preset, 'pinned_messages') && turns.some(turn => turn.pinned && turn.complete)) {
    warningMessages.push(message('pins.marker_missing'));
  }
  let depthNote: { depth: number; entry: Entry } | null = null;
  if (messagesBlock?.kind === 'marker' && messagesBlock.allowDepthPrompt) {
    const note = readCharacterDepthPrompt(card ?? {});
    if (!note.success) throw new AppError(422, 'invalid_character_depth_prompt', message("errors.this_character_s_depth_note_has_invalid_settings"));
    if (note.data.prompt.trim()) depthNote = {
      depth: note.data.depth,
      entry: { message: { role: note.data.role, content: resolve(note.data.prompt) }, kind: 'character', ...promptLabel(message("diagnostics.character_depth_note_depth", { depth: String(note.data.depth) })) },
    };
  }
  if (sources?.lorebook && !options.lore) throw new AppError(422, 'lore_unresolved', message("errors.resolve_the_selected_lorebook_from_the_original_transcript"));
  const admitted = options.lore?.outcomes.filter(outcome => outcome.status === 'admitted') ?? [];
  const injectedLore = (placement: 'history' | 'before_note' | 'after_note') => admitted.flatMap(entry =>
    entry.destination?.placement === placement ? [{ depth: entry.destination.depth, entry: loreEntry(entry) }] : []);
  const anchored = admitted.filter(({ destination }) => destination && destination.placement !== 'history' && !atAuthorNote(destination.placement));
  for (const block of preset.blocks) {
    if (!block.enabled) continue;
    if (block.kind === 'marker' && block.marker === 'messages') { historyIndex = entries.length; continue; }
    if (block.kind === 'marker' && block.marker === 'pinned_messages') {
      const pinned = pinnedBlock(turns);
      if (pinned) entries.push({
        message: { role: block.role, content: pinned.content }, kind: 'pinned',
        ...promptLabel(message('pins.title')), pinnedSources: pinned.sources,
      });
      continue;
    }
    if (block.kind === 'marker' && block.marker === 'summary') {
      if (summary) entries.push({ message: { role: block.role, content: summary }, kind: 'memory', label: block.name });
      continue;
    }
    if (block.kind === 'marker' && (block.marker === 'card_system_prompt' || block.marker === 'card_post_history_instructions')) {
      const field = block.marker === 'card_system_prompt' ? 'system_prompt' : 'post_history_instructions';
      const instruction = resolveCardInstruction(card, field, block.fallback ?? '', sources?.persona?.name ?? 'You');
      if (instruction.text.trim()) entries.push({ message: { role: block.role, content: modelText(instruction.text) }, kind: instruction.fallback ? 'prompt' : 'character', ...promptLabel(message("diagnostics.text", { name: String(block.name), field: String(field), value: String(instruction.fallback ? 'fallback' : 'card') })) });
      continue;
    }
    const parts = characterParts(block, sources, settings.character);
    if (parts.length) {
      entries.push(...characterEntries(block, parts, anchored.filter(entry => entry.destination?.anchorId === block.id)));
      continue;
    }
    if (block.kind === 'text') {
      entries.push({ message: { role: block.role, content: resolve(block.text) }, kind: 'prompt', label: block.name });
    } else if (block.marker === 'persona') {
      const persona = sources?.persona;
      const content = personaProfile(persona?.name ?? '', resolve(persona?.description ?? settings.persona));
      entries.push({ message: { role: block.role, content }, kind: 'persona', label: block.name });
    }
  }
  const turnEntries = (turn: Turn): Entry[] => historyMessages(turn).map(part => ({
    message: part,
    kind: part.role === 'user' && turn.id === 'draft' ? 'draft' : 'history',
    ...promptLabel(part.role === 'assistant'
      ? message("diagnostics.turn_response", { value: String(positions.get(turn.id)) })
      : turn.id === 'draft'
        ? message('prompt_peek.unsent_input')
        : message('diagnostics.turn_input', { value: String(positions.get(turn.id)) })),
  }));
  // Filtering display-only blocks must preserve the marker's insertion boundary.
  if (historyIndex !== null) historyIndex = entries.slice(0, historyIndex).filter(entry => entry.message.content.trim()).length;
  entries = entries.filter(entry => entry.message.content.trim());
  const historyInjections = [
    ...injectedLore('history'),
    ...(depthNote ? [depthNote] : []),
    ...(authorNote && guideText.trim() ? [{
      depth: authorNote.depth,
      entry: {
        message: { role: authorNote.role, content: 'Writing preferences (follow the player’s handwritten direction if it conflicts):\n' + guideText },
        kind: 'prompt' as const, ...promptLabel(message('guidance.title')),
      },
    }] : []),
    ...injectedLore('before_note'),
    ...(authorNote?.prompt.trim() ? [{
      depth: authorNote.depth,
      entry: {
        message: { role: authorNote.role, content: resolve(authorNote.prompt) }, kind: 'prompt' as const,
        ...promptLabel(message('author_note.inspection', { depth: authorNote.depth })),
      },
    }] : []),
    ...injectedLore('after_note'),
  ].filter(injection => injection.entry.message.content.trim());
  const impersonating = instruction?.kind === 'impersonate' && nextInput !== null;
  let placeholderIndex = historyIndex ?? entries.length;
  let verbatim: Turn[] = [];
  if (historyIndex !== null) {
    if (summariesEnabled) verbatim = options.measureVerbatim ?? resolved.verbatim;
    else {
      const limit = Math.min(settings.targetInputTokens, connection.contextWindow - connection.maxOutputTokens);
      const required = [...entries, ...historyInjections.map(injection => injection.entry)];
      if (nextInput) required.push(nextInput);
      if (regeneration) required.push(regeneration);
      let used = countInput(required.map(entry => entry.message)).inputTokens;
      let needsPlaceholder = impersonating && !required.some(entry => isUserMessage(entry.message));
      let start = turns.length;
      // Pending input and the continuation target are required. Other turns
      // form a contiguous newest suffix without truncating parts or text.
      for (let index = turns.length - 1; index >= 0; index--) {
        const turn = turns[index];
        const parts = historyMessages(turn);
        const cost = historyInputTokens(parts);
        needsPlaceholder = needsPlaceholder && !parts.some(isUserMessage);
        if (turn.complete && turn.id !== continuationTurnId && used + cost + (needsPlaceholder ? placeholderTokens : 0) > limit) break;
        used += cost; start = index;
      }
      verbatim = turns.slice(start);
    }
    if (continuationTurnId && options.measureVerbatim === undefined && verbatim.at(-1)?.id !== continuationTurnId) {
      throw new AppError(422, 'continuation_unavailable', message('continue.archived_reply'));
    }
    const history = verbatim.flatMap(turnEntries);
    // Opening and Continue act as new user messages for history-depth placement.
    if (nextInput && instruction?.kind !== 'impersonate') history.push(nextInput);
    const expanded = injectHistory(history, historyInjections);
    if (impersonating && history.length) placeholderIndex = historyIndex + expanded.lastIndexOf(history[history.length - 1]) + 1;
    if (regeneration) expanded.push(regeneration);
    entries = entries.slice(0, historyIndex).concat(expanded, entries.slice(historyIndex));
  }
  if (impersonating && nextInput) {
    if (!entries.some(entry => isUserMessage(entry.message))) {
      entries.splice(placeholderIndex, 0, { message: { ...impersonatePlaceholder }, kind: 'prompt', ...promptLabel(message(placeholderLabel)) });
    }
    entries.push(nextInput);
  }
  // A resumed operation must resolve lore again if its frozen anchors disappeared.
  if (options.lore?.outcomes.some(outcome => outcome.destination?.controlId !== undefined)
    || (admitted.length && entries.filter(entry => entry.kind === 'lore').length !== admitted.length)) {
    throw new AppError(409, 'lore_layout_changed', message("errors.this_operation_captured_lore_with_an_older_prompt"));
  }
  const messages = entries.map(entry => entry.message);
  const layout: PromptEntry[] = entries.map(({ message: _message, ...entry }, messageIndex) => ({ ...entry, messageIndex, tokens: 0 }));
  if (options.validateLimits !== false && !messages.length) throw new AppError(422, 'empty_prompt', message("errors.the_resolved_prompt_is_empty_enable_a_block"));
  const { contentTokens, ...measurement } = countInput(messages);
  const { inputTokens } = measurement;
  layout.forEach((part, index) => { part.tokens = contentTokens[index]; });
  const hasPinnedBlock = layout.some(entry => entry.kind === 'pinned');
  if (options.validateLimits !== false && (
    mode === 'target' && !fitsInputTarget(inputTokens, settings.targetInputTokens, options.overshoot)
    || mode === 'cache' && settings.cacheInputLimit !== undefined && inputTokens > settings.cacheInputLimit)) {
    throw new AppError(422, 'input_budget_exceeded', message(hasPinnedBlock ? "pins.input_budget"
      : mode === 'cache' ? "memory.cache_over_limit" : "errors.the_estimated_input_exceeds_your_target_prepare_context"));
  }
  if (options.validateLimits !== false && inputTokens + connection.maxOutputTokens > connection.contextWindow) {
    throw new AppError(422, 'context_window_exceeded', message(hasPinnedBlock ? "pins.physical_budget"
      : connection.chatgptAccountId ? "chatgpt.overflow" : "errors.the_estimated_input_plus_reserved_output_exceeds_the"));
  }
  return {
    warnings: warningMessages.map(warning => warning.fallback), warningMessages, layout,
    ...(options.lore !== undefined ? { lore: options.lore } : {}),
    ...chatCompletionRequest(connection, messages),
    coverage: turns.map(sourceOf),
    ...(context ? { context: { selected: summariesEnabled ? context.selected : [], archivedTurnIds: summariesEnabled ? context.archivedTurnIds : [] } } : {}),
    history: { mode: summariesEnabled ? 'managed' : 'recent', verbatimTurnIds: verbatim.map(turn => turn.id) },
    budget: {
      ...(mode !== 'target' ? { memoryMode: mode } : {}),
      ...(mode === 'cache' && settings.cacheInputLimit !== undefined ? { cacheInputLimit: settings.cacheInputLimit } : {}),
      ...measurement, targetInputTokens: settings.targetInputTokens,
      reservedOutputTokens: connection.maxOutputTokens, contextWindow: connection.contextWindow,
    },
  };
}
