export const standardPresetIds = {
  ru: { prompts: 'default', contexts: 'default-context' },
  en: { prompts: 'default-en', contexts: 'default-context-en' },
} as const;

export function standardPresetLocale(interfaceLocale: string): keyof typeof standardPresetIds {
  return interfaceLocale.split('-')[0].toLowerCase() === 'ru' ? 'ru' : 'en';
}
