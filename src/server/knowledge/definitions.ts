import { tavernPositions, tavernRoles } from '../../core/lorebook-exchange.js';
import { defaultAppearance, themeSchema } from '../../shared/appearance.js';
import { authorNoteSettingsSchema, defaultAuthorNote } from '../../shared/author-note.js';
import { characterCardLimits } from '../../shared/character-card-limits.js';
import { defaultChatBehavior } from '../../shared/chat-behavior.js';
import { defaultChatPolicy, legacyChatPolicy } from '../../shared/chat-defaults.js';
import { builtInParametersSchema, reasoningEffortSchema, stopSequenceLimit } from '../../shared/connection-parameters.js';
import { newContextPresetDefaults } from '../../shared/default-context-preset.js';
import { characterFields, libraryKindSchema, markers, singlePromptMarkers } from '../../shared/library.js';
import { LOREBOOK_ENTRY_LIMIT, LOREBOOK_FILE_LIMIT, lorePlacements, newLorebook, newLoreEntry } from '../../shared/lorebook.js';
import { operatorTurnPictureBytes } from '../operator-turn-pictures.js';
import { pictureLimits } from '../../shared/pictures.js';
import { maxTurnPicturesPerUpload } from '../../shared/turn-pictures.js';
import { memoryModeSchema } from '../../shared/memory-mode.js';
import { standardOperatorPermissions } from '../../shared/operator.js';
import { standardPresets, type StandardPreset } from '../../shared/standard-presets.js';

function presets(kind: StandardPreset['kind']) {
  return standardPresets.filter(preset => preset.kind === kind)
    .map(({ id, data, locale, version }) => ({ id, name: data.name, locale, version }));
}

// Project factory values explicitly. No saved settings, prompt text or library records.
export function applicationDefinitions() {
  const book = newLorebook(), entry = newLoreEntry('default'), context = newContextPresetDefaults;
  return {
    lorebooks: {
      defaults: { scanDepth: book.scanDepth, tokenBudget: book.tokenBudget, recursiveScanning: book.recursiveScanning },
      entryDefaults: { placement: entry.placement, depth: entry.depth, scanDepth: entry.scanDepth, role: entry.role },
      worldInfoPositions: Object.fromEntries(tavernPositions.entries()),
      worldInfoHistoryRoles: Object.fromEntries(tavernRoles.entries()),
      placements: [...lorePlacements], maxEntries: LOREBOOK_ENTRY_LIMIT, maxFileBytes: LOREBOOK_FILE_LIMIT,
    },
    prompts: { markers: [...markers], uniqueEnabledMarkers: [...singlePromptMarkers], factoryPresets: presets('prompts') },
    memory: {
      modes: memoryModeSchema.options, factoryPresets: presets('contexts'),
      newPreset: { minTail: context.minTail, minTailTokens: context.minTailTokens, batchSize: context.batchSize,
        summaryTokens: context.summaryTokens, promotionGroup: context.promotionGroup, retainedPerLevel: context.retainedPerLevel },
    },
    pictures: { maxTurnPicturesPerUpload, operatorTurnPictureBytes, maxBytesPerPicture: pictureLimits.bytes, previewEdge: pictureLimits.previewEdge },
    characters: { fields: [...characterFields], cardLimits: characterCardLimits },
    'author-note': { defaults: defaultAuthorNote, roles: authorNoteSettingsSchema.shape.role.options },
    connections: { parameters: Object.keys(builtInParametersSchema.shape), reasoningEffort: reasoningEffortSchema.options, stopSequenceLimit },
    chats: { firstSetup: defaultChatPolicy, legacy: legacyChatPolicy },
    library: { kinds: libraryKindSchema.options },
    settings: { defaultChatBehavior },
    appearance: { defaults: defaultAppearance, themes: themeSchema.options },
    operator: { standardPermissions: standardOperatorPermissions },
  };
}
