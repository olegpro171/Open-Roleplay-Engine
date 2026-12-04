import { describe, expect, it } from 'vitest';
import { assembleRequest } from '../src/core/prompt.js';
import { resolveLore } from '../src/core/lorebook.js';
import { countInput } from '../src/core/tokens.js';
import { promptSchema, type PromptSources } from '../src/shared/library.js';
import { lorebookSchema, newLorebook, newLoreEntry } from '../src/shared/lorebook.js';

const connection = { name: 'Synthetic', endpoint: 'http://localhost/v1', model: 'synthetic', contextWindow: 10000, maxOutputTokens: 100, customParameters: {} };
const settings = { title: 'Fields', instructions: '', character: '', persona: '', targetInputTokens: 5000 };
const character = { id: 'card', revision: 2, name: 'Mira', description: '{{char}} meets {{user}}.', personality: 'Patient', scenario: 'Tower', mes_example: 'Example', first_mes: 'GREETING EXCLUDED' };
function sources(blocks: unknown[]): PromptSources {
  return { prompt: { ...promptSchema.parse({ name: 'Fields', blocks }), id: 'preset', revision: 1 }, character, persona: { id: 'persona', revision: 1, name: 'Leon', description: '' } };
}
const marker = (id: string, source = 'character', fields?: string[]) => ({ id, name: id, kind: 'marker', marker: source, enabled: true, role: 'user', ...(fields ? { fields } : {}) });
const request = (input: PromptSources) => assembleRequest(connection, settings, [], input);

describe('Roleplay profiles in outgoing messages', () => {
  it('sends one labelled character profile and one named player persona', () => {
    const input = sources([marker('My card'), { ...marker('My persona', 'persona'), role: 'assistant' }]);
    input.persona = { ...input.persona!, description: 'Keeps a journal.' };
    const combined = request(input);
    expect(combined.body.messages).toEqual([
      { role: 'user', content: 'Character profile: Mira\nMira meets Leon.\n\nPersonality:\nPatient\n\nScenario:\nTower\n\nExample dialogue:\nExample' },
      { role: 'assistant', content: 'Player persona: Leon\nKeeps a journal.' },
    ]);
    expect(combined.layout?.map(part => [part.messageIndex, part.label, part.kind])).toEqual([
      [0, 'My card', 'character'], [1, 'My persona', 'persona'],
    ]);
    expect(combined.budget.inputTokens).toBe(countInput(combined.body.messages).inputTokens);
  });

  it('honors individual marker boundaries, roles, and custom labels', () => {
    const input = sources([marker('Identity', 'name'), marker('Player', 'persona'),
      { ...marker('Traits', 'personality'), role: 'assistant' }, marker('Bio', 'description')]);
    const preview = request(input);
    expect(preview.body.messages).toEqual([
      { role: 'user', content: 'Character profile: Mira' }, { role: 'user', content: 'Player persona: Leon' },
      { role: 'assistant', content: 'Character profile:\nPersonality:\nPatient' },
      { role: 'user', content: 'Character profile:\nMira meets Leon.' },
    ]);
    expect(preview.layout?.map(part => part.label)).toEqual(['Identity', 'Player', 'Traits', 'Bio']);
  });

  it('omits empty profiles without charging a heading or message frame', () => {
    const text = { id: 'rule', name: 'Rule', kind: 'text', role: 'system', enabled: true, text: 'Keep watch.' };
    const input = sources([marker('My card'), marker('Player', 'persona'), text]);
    input.character = { ...character, name: '![](portrait)', description: '  ', personality: '', scenario: '', mes_example: '' };
    input.persona = { ...input.persona!, name: '![](portrait)', description: '{{user}}' };
    const preview = request(input);
    expect(preview.body.messages).toEqual([{ role: 'system', content: 'Keep watch.' }]);
    expect(preview.budget).toEqual(request(sources([text])).budget);
  });

  it('inserts names literally and filters each field before adding headings or resolving lore anchors', async () => {
    const input = sources([marker('My card'), marker('Player', 'persona')]);
    input.character = { ...character, name: '{{user}} $&', description: '{{char}}', personality: '{{user}}', scenario: '![](pic)', mes_example: '' };
    input.persona = { ...input.persona!, name: '![](pic)', description: '  {{char}}  ' };
    input.lorebook = { ...newLorebook(), id: 'book', revision: 1, entries: [
      { ...newLoreEntry('hidden'), constant: true, placement: 'personality', content: 'Invisible anchor' },
    ] };
    const lore = await resolveLore({ book: input.lorebook, sources: input, turns: [], state: { epoch: 0, entries: {} } }, async () => ({ matched: false }));
    const preview = assembleRequest(connection, settings, [], input, undefined, { lore });
    expect(preview.body.messages).toEqual([
      { role: 'user', content: 'Character profile: {{user}} $&\n{{user}} $&' },
      { role: 'user', content: 'Player persona:\n  {{user}} $&  ' },
    ]);
    expect(lore.outcomes[0].reason).toBe('unavailable_destination');
  });

  it('requires fresh lore resolution if a retained placement no longer has a visible field', async () => {
    const input = sources([marker('My card')]);
    input.character = { ...character, description: '{{user}}' };
    input.lorebook = { ...newLorebook(), id: 'book', revision: 1, entries: [
      { ...newLoreEntry('anchored'), constant: true, placement: 'after_desc', content: 'Keep this lore.' },
    ] };
    const lore = await resolveLore({ book: input.lorebook, sources: input, turns: [], state: { epoch: 0, entries: {} } }, async () => ({ matched: false }));
    expect(lore.outcomes[0].status).toBe('admitted');
    input.persona = { ...input.persona!, name: '![](pic)' };
    expect(() => assembleRequest(connection, settings, [], input, undefined, { lore })).toThrow('older prompt layout');
  });

  it('uses canonical order, omits unchecked/empty fields, and keeps names available for macros', () => {
    const input = sources([marker('Character', 'character', ['scenario', 'description', 'examples'])]);
    input.character = { ...character, scenario: '  ' };
    expect(request(input).body.messages).toEqual([{ role: 'user', content: 'Character profile:\nMira meets Leon.\n\nExample dialogue:\nExample' }]);
    expect(() => request(sources([marker('Character', 'character', [])]))).toThrow('resolved prompt is empty');
    expect(promptSchema.safeParse({ name: 'Empty group', blocks: [marker('Character', 'character', [])] }).success).toBe(true);
    for (const fields of [['first_mes'], ['description', 'description']]) {
      expect(promptSchema.safeParse({ name: 'Invalid', blocks: [marker('Character', 'character', fields)] }).success).toBe(false);
    }
    expect(promptSchema.safeParse({ name: 'Invalid', blocks: [marker('Persona', 'persona', ['description'])] }).success).toBe(false);
  });

  it('enforces the complete framing cost without dropping any selected field', () => {
    const input = sources([marker('Character')]), full = request(input);
    expect(assembleRequest(connection, { ...settings, targetInputTokens: full.budget.inputTokens }, [], input).body).toEqual(full.body);
    expect(() => assembleRequest(connection, { ...settings, targetInputTokens: full.budget.inputTokens - 1 }, [], input)).toThrow('exceeds your target');
    expect(() => assembleRequest({ ...connection, contextWindow: full.budget.inputTokens + 99 }, settings, [], input)).toThrow('Connection context window');
  });

  it('anchors automatic lore to included fields and group boundaries, without lore controls', async () => {
    const input = sources([marker('Character', 'character', ['description', 'scenario']), marker('Later', 'personality')]);
    const entries = [
      ['before_char', 'Before'], ['after_char', 'After'], ['before_desc', 'Before description'],
      ['after_desc', 'After description'], ['personality', 'After personality'], ['scenario', 'After scenario'],
      ['history', 'NO HISTORY'],
    ].map(([placement, content], index) => ({ ...newLoreEntry(String(index)), placement, content, constant: true }));
    input.lorebook = { ...lorebookSchema.parse({ ...newLorebook(), entries }), id: 'book', revision: 1 };
    const lore = await resolveLore({ book: input.lorebook, sources: input, turns: [], state: { epoch: 0, entries: {} } }, async () => ({ matched: false }));
    const result = assembleRequest(connection, settings, [], input, undefined, { lore });
    expect(result.body.messages.map(message => message.content)).toEqual(['Before', 'Before description', 'Character profile:\nMira meets Leon.', 'After description', 'Character profile:\nScenario:\nTower', 'After scenario', 'Character profile:\nPersonality:\nPatient', 'After personality', 'After']);
    expect(result.body.messages.filter(message => message.content === 'Before')[0].role).toBe('system');
    expect(lore.outcomes.find(outcome => outcome.id === '6')?.reason).toBe('unavailable_destination');
    const historical = { ...lore, outcomes: lore.outcomes.map(outcome => outcome.destination ? { ...outcome, destination: { ...outcome.destination, controlId: 'retired-control' } } : outcome) };
    const before = structuredClone(historical);
    expect(() => assembleRequest(connection, settings, [], input, undefined, { lore: historical })).toThrow('older prompt layout');
    expect(historical).toEqual(before);
  });
});
