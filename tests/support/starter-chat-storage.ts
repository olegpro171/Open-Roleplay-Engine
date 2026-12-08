// Story workflow fixtures represent a returning browser with the seeded chat selected.
export function starterChatStorage(origin: string) {
  return { cookies: [], origins: [{ origin, localStorage: [{ name: 'roleplay-chat', value: 'main' }] }] };
}
