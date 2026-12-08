import { z } from 'zod';

export const chatColumnWidth = { min: 550, max: 1050, step: 50 } as const;
const chatColumnWidthSchema = z.number().int().min(chatColumnWidth.min).max(chatColumnWidth.max).multipleOf(chatColumnWidth.step);

export const chatTextScales = [90, 100, 110, 120] as const;
export const chatTextScaleSchema = z.union(chatTextScales.map(scale => z.literal(scale)));
export type ChatTextScale = z.infer<typeof chatTextScaleSchema>;
export const speechColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a six-digit hex color.').transform(value => value.toLowerCase());
export const themeSchema = z.enum(['dark', 'light', 'midnight-black', 'porcelain']);
export type Theme = z.infer<typeof themeSchema>;
export const appearanceSchema = z.object({
  characterSpeechColor: speechColorSchema.nullable(),
  personaSpeechColor: speechColorSchema.nullable(),
  theme: themeSchema,
  appIconTheme: themeSchema.nullable(),
  chatTextScale: chatTextScaleSchema,
  chatColumnWidth: chatColumnWidthSchema,
  displayCharacterPicture: z.boolean(),
  showSpeakerNames: z.boolean(),
  showReasoningDuringGeneration: z.boolean(),
  showTurnTokenUsage: z.boolean(),
}).strict();
export const defaultAppearance: Appearance = { theme: 'dark', appIconTheme: null, characterSpeechColor: null, personaSpeechColor: null, chatTextScale: 100, chatColumnWidth: chatColumnWidth.max, displayCharacterPicture: true, showSpeakerNames: true, showReasoningDuringGeneration: false, showTurnTokenUsage: false };
export const appearanceStatusSchema = z.object({ revision: z.number().int().nonnegative(), settings: appearanceSchema }).strict();
export type Appearance = z.infer<typeof appearanceSchema>;
export type AppearanceStatus = z.infer<typeof appearanceStatusSchema>;
