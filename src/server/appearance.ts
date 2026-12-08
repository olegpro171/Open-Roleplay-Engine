import { message } from '../shared/localization.js';
import { readFileSync, writeFileSync, renameSync, existsSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { appearanceSchema, appearanceStatusSchema, defaultAppearance, type AppearanceStatus } from '../shared/appearance.js';
import { AppError } from '../core/errors.js';

// Legacy colors remain explicit overrides, including values equal to the old default.
const legacyColors = appearanceSchema.pick({ characterSpeechColor: true, personaSpeechColor: true })
  .extend({ characterSpeechColor: appearanceSchema.shape.characterSpeechColor.unwrap(), personaSpeechColor: appearanceSchema.shape.personaSpeechColor.unwrap() });
const legacySavedSchema = appearanceStatusSchema.extend({
  version: z.literal(1), settings: legacyColors,
}).strict().transform(value => ({ ...value, settings: { ...defaultAppearance, ...value.settings } }));
const version2SavedSchema = appearanceStatusSchema.extend({
  version: z.literal(2), settings: legacyColors.extend({ chatTextScale: appearanceSchema.shape.chatTextScale }),
}).strict().transform(value => ({ ...value, settings: { ...defaultAppearance, ...value.settings } }));
const version3SavedSchema = appearanceStatusSchema.extend({
  version: z.literal(3), settings: legacyColors.extend({ chatTextScale: appearanceSchema.shape.chatTextScale, displayCharacterPicture: z.boolean() }),
}).strict().transform(value => ({ ...value, settings: { ...defaultAppearance, ...value.settings } }));
const version8Settings = appearanceSchema.omit({ showSpeakerNames: true });
const version7Settings = version8Settings.omit({ showTurnTokenUsage: true });
const version6Settings = version7Settings.omit({ chatColumnWidth: true });
const version5Settings = version6Settings.omit({ appIconTheme: true });
const version4SavedSchema = appearanceStatusSchema.extend({
  version: z.literal(4), settings: version5Settings.omit({ showReasoningDuringGeneration: true }),
}).strict().transform(value => ({ ...value, settings: { ...defaultAppearance, ...value.settings } }));
const version5SavedSchema = appearanceStatusSchema.extend({
  version: z.literal(5), settings: version5Settings,
}).strict().transform(value => ({ ...value, settings: { ...defaultAppearance, ...value.settings } }));
const version6SavedSchema = appearanceStatusSchema.extend({
  version: z.literal(6), settings: version6Settings,
}).strict().transform(value => ({ ...value, settings: { ...defaultAppearance, ...value.settings } }));
const version7SavedSchema = appearanceStatusSchema.extend({
  version: z.literal(7), settings: version7Settings,
}).strict().transform(value => ({ ...value, settings: { ...defaultAppearance, ...value.settings } }));
const version8SavedSchema = appearanceStatusSchema.extend({
  version: z.literal(8), settings: version8Settings,
}).strict().transform(value => ({ ...value, settings: { ...defaultAppearance, ...value.settings } }));
const savedSchema = z.union([legacySavedSchema, version2SavedSchema, version3SavedSchema, version4SavedSchema,
  version5SavedSchema, version6SavedSchema, version7SavedSchema, version8SavedSchema, appearanceStatusSchema.extend({ version: z.literal(9) }).strict()]);
// Older open clients preserve newer appearance preferences when saving.
const saveSchema = appearanceStatusSchema.extend({ settings: appearanceSchema.partial({
  chatColumnWidth: true, showReasoningDuringGeneration: true, theme: true, appIconTheme: true,
  chatTextScale: true, displayCharacterPicture: true, showSpeakerNames: true, showTurnTokenUsage: true,
}) });

export class AppearanceSettings {
  constructor(private file: string) {}

  status(): AppearanceStatus {
    try {
      const { revision, settings } = savedSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
      return { revision, settings };
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { revision: 0, settings: { ...defaultAppearance } };
      const failure = new AppError(500, 'appearance_unavailable', message("errors.saved_chat_appearance_settings_could_not_be_read"));
      failure.cause = error;
      throw failure;
    }
  }

  save(value: unknown): AppearanceStatus {
    const input = saveSchema.parse(value);
    const current = this.status();
    if (input.revision !== current.revision) throw new AppError(409, 'appearance_conflict', message("errors.chat_appearance_changed_in_another_window_reload_chat"));
    const next = { revision: current.revision + 1, settings: {
      ...input.settings,
      showReasoningDuringGeneration: input.settings.showReasoningDuringGeneration ?? current.settings.showReasoningDuringGeneration,
      showTurnTokenUsage: input.settings.showTurnTokenUsage ?? current.settings.showTurnTokenUsage,
      theme: input.settings.theme ?? current.settings.theme,
      appIconTheme: input.settings.appIconTheme === undefined ? current.settings.appIconTheme : input.settings.appIconTheme,
      chatColumnWidth: input.settings.chatColumnWidth ?? current.settings.chatColumnWidth,
      chatTextScale: input.settings.chatTextScale ?? current.settings.chatTextScale,
      displayCharacterPicture: input.settings.displayCharacterPicture ?? current.settings.displayCharacterPicture,
      showSpeakerNames: input.settings.showSpeakerNames ?? current.settings.showSpeakerNames,
    } };
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      try {
        writeFileSync(temporary, JSON.stringify({ version: 9, ...next }), { mode: 0o600, flag: 'wx' });
        renameSync(temporary, this.file);
      } finally {
        if (existsSync(temporary)) unlinkSync(temporary);
      }
    } catch (error) {
      const failure = new AppError(500, 'appearance_save_failed', message("errors.chat_appearance_could_not_be_saved_previous_settings"));
      failure.cause = error;
      throw failure;
    }
    return next;
  }
}
