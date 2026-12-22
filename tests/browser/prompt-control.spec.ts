import { navigateWorkspace } from './workspace-navigation';
import { chooseNewMarker, selectLibraryCategory } from './library-card-helpers';
import { openChatTool } from './chat-tools';
import { expect, type Locator } from '@playwright/test';
import { themeSchema } from '../../src/shared/appearance';
import { test } from './appearance-test';
import type { ChatSnapshot, RequestPreview } from '../../src/shared/contracts';
import type { LibrarySnapshot } from '../../src/shared/library';

test('edits explicit markers, uses recent history, and enables preparation again without losing saved memory', async ({ page, request }) => {
  const session = await request.get('/api/session').then(response => response.json());
  const { endpoint } = await request.get('/__test/endpoint').then(response => response.json());
  await request.post('/__test/mode', { data: { mode: 'normal' } });
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  const library = () => page.request.get('/api/library').then(response => response.json() as Promise<LibrarySnapshot>);
  const command = async (url: string, data: unknown, method = 'POST') => {
    const response = await page.request.fetch(url, { method, headers: { Origin: 'http://127.0.0.1:4173' }, data });
    expect(response.ok(), await response.text()).toBe(true); return response.json();
  };
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Prompts');
  await page.getByRole('button', { name: 'New prompt', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Explicit prompt proof');
  await page.getByRole('button', { name: 'Expand block 5', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Marker source for block 5', exact: true })).toContainText('Summary');
  await expect(page.locator('body')).not.toContainText('future compaction');
  await page.getByRole('checkbox', { name: 'Enable block 5', exact: true }).uncheck();
  const review = page.getByRole('button', { name: '1 warning', exact: true });
  await page.getByRole('tab', { name: 'Action instructions' }).click();
  await expect(page.getByRole('button', { name: 'Add marker' })).toBeHidden();
  await review.click();
  const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
  await expect(warning).toContainText('Summary marker is absent or disabled. Summaries will not be sent.');
  await page.keyboard.press('Escape');
  await expect(review).not.toBeFocused();
  await page.getByRole('tab', { name: 'Main prompt' }).click();
  await page.getByRole('checkbox', { name: 'Enable block 5', exact: true }).check();
  await expect(review).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Enable block 5', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const prompt = (await library()).prompts.find(item => item.name === 'Explicit prompt proof')!;
  const model = await command('/api/library', { revision: (await library()).revision, kind: 'connections', data: { name: 'Prompt proof model', endpoint, model: 'synthetic-roleplay', contextWindow: 100_000, maxOutputTokens: 1_000, customParameters: {} } });
  const summary = await command('/api/library', { revision: (await library()).revision, kind: 'connections', data: { name: 'Prompt proof summaries', endpoint, model: 'synthetic-summary', contextWindow: 100_000, maxOutputTokens: 1_000, customParameters: {} } });
  const preset = (await library()).contexts[0];
  await command(`/api/library/${preset.id}`, { revision: (await library()).revision, kind: 'contexts', data: { name: preset.name, connectionId: summary.id, minTail: 1, batchSize: 2, summaryTokens: 100, promotionGroup: 2, retainedPerLevel: 0, extractionPrompt: preset.extractionPrompt, promotionPrompt: preset.promotionPrompt } }, 'PUT');
  const chat = await command('/api/chats', { title: 'Explicit prompt chat', targetInputTokens: 350, memoryMode: 'target', connectionId: model.id, promptId: prompt.id, characterId: null, personaId: null, contextPresetId: preset.id });
  const state = () => page.request.get(`/api/chats/${chat.id}`).then(response => response.json() as Promise<ChatSnapshot>);
  await command(`/api/__test/transcripts/${chat.id}`, { revision: (await state()).revision, turns: Array.from({ length: 14 }, (_, i) => ({ user: `USER ${i}. ` + 'A brass key. '.repeat(20), assistant: `ASSISTANT ${i}. ` + 'The cellar is locked. '.repeat(10), complete: true })) }, 'PUT');
  await page.reload();
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Chats');
  await page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Explicit prompt chat', exact: true }) }).click();
  await navigateWorkspace(page, 'Story');
  await openChatTool(page, 'Inspect memory');
  await expect(page.getByTestId('memory-status')).toContainText('Summaries are disabled');
  await expect(page.getByRole('button', { name: 'Prepare chat', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save next summary', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Repair summaries', exact: true })).toHaveCount(0);
  const requests = () => page.request.get('/__test/requests').then(response => response.json() as Promise<{ body: object }[]>);
  const calls = (await requests()).length;
  await navigateWorkspace(page, 'Story');
  await page.locator('.context-dropdown > summary').click();
  await page.getByRole('button', { name: 'Prompt peek', exact: true }).click();
  const peek = page.getByRole('dialog', { name: 'Prompt peek' });
  await expect(peek).toContainText('Turn 14');
  await expect(peek).not.toContainText(/Turn 1 (input|response)/);
  await expect(peek).not.toContainText('[Memory L');
  const peekReview = peek.getByRole('button', { name: 'Review warnings', exact: true });
  await peekReview.click();
  await expect(warning).toContainText('Summary marker is absent or disabled. Summaries will not be sent.');
  await page.keyboard.press('Escape');
  await expect(warning).toHaveCount(0);
  await expect(peekReview).not.toBeFocused();
  await expect(peek.getByRole('heading', { level: 2 })).toBeFocused();
  await page.getByRole('button', { name: 'Close peek', exact: true }).click();
  await page.getByRole('textbox', { name: 'Your next turn', exact: true }).fill('I return the key.');
  await expect.poll(async () => {
    const response = await page.request.post(`/api/chats/${chat.id}/preview`, { headers: { Origin: 'http://127.0.0.1:4173' }, data: { revision: (await state()).revision, inspection: true, text: 'I return the key.' } });
    return response.status();
  }).toBe(200);
  const preview = await page.request.post(`/api/chats/${chat.id}/preview`, { headers: { Origin: 'http://127.0.0.1:4173' }, data: { revision: (await state()).revision, inspection: true, text: 'I return the key.' } }).then(response => response.json() as Promise<RequestPreview>);
  await page.getByRole('button', { name: /^Send/ }).click();
  await expect.poll(async () => (await state()).generations[0]?.status).toBe('succeeded');
  expect((await requests()).length).toBe(calls + 1);
  expect((await requests()).at(-1)!.body).toEqual(preview.body);
  expect((await state()).context.jobs).toEqual([]);
  const enabledBlocks = prompt.blocks.map(block => ({ ...block, enabled: block.enabled || block.kind === 'marker' && block.marker === 'summary' }));
  await command(`/api/library/${prompt.id}`, { revision: (await library()).revision, kind: 'prompts', data: { name: prompt.name, blocks: enabledBlocks } }, 'PUT');
  await navigateWorkspace(page, 'Story');
  await openChatTool(page, 'Inspect memory');
  await expect(page.getByRole('button', { name: 'Prepare chat', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Prepare chat', exact: true }).click();
  await expect(page.getByTestId('memory-status')).toContainText('Current input fits.', { timeout: 15_000 });
  const memory = structuredClone((await state()).context);
  expect(memory.summaries.length).toBeGreaterThan(0);
  await command(`/api/library/${prompt.id}`, { revision: (await library()).revision, kind: 'prompts', data: { name: prompt.name, blocks: prompt.blocks } }, 'PUT');
  await expect(page.getByTestId('memory-status')).toContainText('Summaries are disabled');
  const savedCoverage = page.getByRole('region', { name: 'Branch coverage' });
  await expect(savedCoverage.getByRole('button', { name: /disabled in prompt/ }).first()).toBeVisible();
  await expect(page.getByTestId('summary-authority')).toContainText('Summaries are disabled.');
  expect((await state()).context).toEqual(memory);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/prompt-control-phone.png', fullPage: true });
});

test('saves a prompt with every block removed and shows generic advisory warnings', async ({ page, request }) => {
  const session = await request.get('/api/session').then(response => response.json());
  await page.goto('/'); await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Libraries', exact: true }).click();
  await selectLibraryCategory(page, 'Prompts');
  await page.getByRole('button', { name: 'New prompt', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Empty prompt proof');
  const blocks = await page.locator('.prompt-block').count();
  for (let i = 0; i < blocks; i++) await page.getByRole('button', { name: 'Remove block 1', exact: true }).click();
  await expect(page.locator('.prompt-block')).toHaveCount(0);
  await page.getByRole('button', { name: '7 warnings', exact: true }).click();
  const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
  await expect(warning.getByRole('listitem')).toHaveCount(7);
  await warning.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Empty prompt proof');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Empty prompt proof', exact: true })).toBeVisible();
  const library = await page.request.get('/api/library').then(response => response.json() as Promise<LibrarySnapshot>);
  expect(library.prompts.find(prompt => prompt.name === 'Empty prompt proof')!.blocks).toEqual([]);
});

test('keeps prompt tools reachable midway through a long preset and focuses each appended block', async ({ page, setAppearance }, testInfo) => {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  const name = 'Long prompt toolbar';
  const blocks = Array.from({ length: 98 }, (_, i) => ({
    id: 'tool-' + i, name: 'Passage ' + (i + 1), kind: 'text', role: 'system', enabled: true, text: 'At the harbor.',
  }));
  const saved = await page.request.post('/api/library', { headers: { Origin: 'http://127.0.0.1:4173' },
    data: { kind: 'prompts', revision: library.revision, data: { name, blocks } } });
  expect(saved.ok(), await saved.text()).toBe(true);
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Prompts');
  await page.getByRole('button', { name, exact: true }).click();

  const addText = page.getByRole('button', { name: 'Add text block', exact: true });
  const addMarker = page.getByRole('button', { name: 'Add marker', exact: true });
  const warnings = page.getByRole('button', { name: '7 warnings', exact: true });
  const reachesControl = (locator: Locator) => locator.evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  });
  for (const theme of themeSchema.options) {
    await setAppearance({ theme });
    for (const width of [1440, 975, 974, 801, 800, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.getByRole('region', { name: 'Prompt block 49', exact: true }).evaluate(el => el.scrollIntoView({ block: 'center' }));
      await expect(page.getByLabel('Name', { exact: true })).not.toBeInViewport();
      for (const control of [addText, addMarker, warnings, page.getByRole('tab', { name: 'Main prompt' }), page.getByRole('tab', { name: 'Action instructions' }), page.getByRole('button', { name: 'Save', exact: true })]) {
        expect(await reachesControl(control), `${theme} ${width}px: ${await control.textContent()}`).toBe(true);
      }
      if ([1440, 390, 320].includes(width)) {
        await page.screenshot({ path: testInfo.outputPath(`toolbar-${theme}-${width}.png`) });
      }
    }
  }
  await addText.focus();
  await addText.press('Enter');
  const text = page.getByRole('region', { name: 'Prompt block 99', exact: true }).getByLabel('Block text');
  await expect(text).toBeFocused();
  expect(await reachesControl(text)).toBe(true);
  await text.fill('Continue from the harbor.');
  await addMarker.click();
  await chooseNewMarker(page, 'Character description');
  const marker = page.getByRole('combobox', { name: 'Marker source for block 100', exact: true });
  await expect(marker).toBeFocused();
  expect(await reachesControl(marker)).toBe(true);
  await expect(addText).toBeDisabled();
  await addMarker.click();
  await expect(page.getByRole('dialog').getByRole('region', { name: 'Summary — saved chat memory' }).getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await page.getByRole('dialog').getByText(/^Character fields\b/).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Go to #100' }).click();
  await expect(marker).toBeFocused();
  await marker.click();
  await page.getByRole('option', { name: 'Summary — saved chat memory', exact: true }).click();
  await expect(page.getByRole('button', { name: '6 warnings' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove block 100', exact: true }).click();
  await expect(addText).toBeEnabled();
  await expect(addMarker).toBeEnabled();
  await expect(text).toHaveValue('Continue from the harbor.');
});

test('finds renamed and repeated sources and repairs missing coverage in the draft', async ({ page, setAppearance }, testInfo) => {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  const name = 'Harbor placements';
  const marker = (id: string, marker: string, name: string) => ({ id, marker, name, kind: 'marker', enabled: true, role: 'system' });
  const blocks = [
    { ...marker('pins', 'pinned_messages', 'Keepsakes'), role: 'assistant', enabled: false },
    { ...marker('card', 'character', 'Crew dossier'), fields: ['name', 'description', 'examples'] },
    marker('scene', 'scenario', 'At sea'), marker('desc', 'description', 'Portrait'),
    marker('persona', 'persona', 'Sailor'), marker('memory', 'summary', 'Logbook'),
    marker('turns', 'messages', 'Recent dialogue'), marker('system', 'card_system_prompt', 'Opening'),
    { ...marker('old-desc', 'description', 'Old portrait'), enabled: false },
  ];
  const created = await page.request.post('/api/library', { headers: { Origin: 'http://127.0.0.1:4173' },
    data: { kind: 'prompts', revision: library.revision, data: { name, blocks } } });
  expect(created.ok(), await created.text()).toBe(true);
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Prompts');
  await page.getByRole('button', { name, exact: true }).click();
  const add = page.getByRole('button', { name: 'Add marker', exact: true });
  const picker = page.getByRole('dialog', { name: 'Add marker', exact: true });
  const pins = 'Pinned messages — excerpts from pinned turns';
  const desc = picker.getByRole('region', { name: 'Character description', exact: true });
  const fields = picker.locator('summary').filter({ hasText: 'Character fields' });
  const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
  const editSource = (n: number) => page.getByRole('combobox', { name: `Marker source for block ${n}`, exact: true });
  for (const theme of themeSchema.options) {
    await setAppearance({ theme });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 820 });
      await add.click();
      const missing = picker.getByRole('group', { name: 'Missing' });
      const pinsRow = picker.getByRole('group', { name: 'Disabled' }).getByRole('region', { name: pins });
      const active = picker.getByRole('group', { name: 'In use' });
      await expect(missing.getByRole('region', { name: /^Card post-history/ }).getByRole('button', { name: 'Add' })).toBeEnabled();
      await expect(pinsRow.getByRole('button', { name: 'Go to #1' })).toHaveAccessibleDescription('#1 — Keepsakes');
      await expect(pinsRow.getByRole('button', { name: 'Enable block 1' })).toBeEnabled();
      await expect(pinsRow.getByRole('button', { name: /^Add/ })).toHaveCount(0);
      await expect(active.getByRole('button', { name: 'Go to #6' })).toHaveAccessibleDescription('#6 — Logbook');
      await expect(desc).toBeHidden();
      await picker.screenshot({ path: testInfo.outputPath(`picker-${theme}-${width}.png`) });
      await fields.click();
      await expect(desc).toBeInViewport();
      await expect(desc.getByRole('button', { name: 'Go to #2' })).toHaveAccessibleDescription('Via #2 — Crew dossier');
      await expect(desc.getByRole('button', { name: 'Go to #4' })).toHaveAccessibleDescription('#4 — Portrait');
      await expect(desc.getByRole('button', { name: 'Go to #9' })).toHaveAccessibleDescription('Disabled at #9 Old portrait');
      const enabledColor = await desc.getByText('#4 — Portrait').evaluate(el => getComputedStyle(el).color);
      await expect(desc.getByText('Disabled at #9 Old portrait')).toHaveCSS('color', enabledColor);
      await expect(picker.getByRole('heading', { name: 'Disabled' })).not.toHaveCSS('color', enabledColor);
      await expect(desc.getByRole('button', { name: 'Add another', exact: true })).toBeEnabled();
      await expect(desc.getByRole('button', { name: 'Enable block 9' })).toBeEnabled();
      await expect(picker.getByRole('region', { name: 'Character personality' }).getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
      await desc.scrollIntoViewIfNeeded();
      await picker.screenshot({ path: testInfo.outputPath(`fields-${theme}-${width}.png`) });
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '3 warnings' }).click();
      await expect(warning).toContainText('Character fields omitted from the prompt: Personality.');
      await expect(warning).toContainText('Pinned turns won’t be included as pinned excerpts.');
      await warning.screenshot({ path: testInfo.outputPath(`warnings-${theme}-${width}.png`) });
      await page.keyboard.press('Escape');
      await expect(page.locator('.prompt-block')).toHaveCount(blocks.length);
    }
  }
  await add.press('Enter');
  await expect(picker.getByRole('heading', { name: 'Add marker' })).toBeFocused();
  await fields.press('Enter');
  await desc.getByRole('button', { name: 'Enable block 9' }).press('Enter');
  await expect(editSource(9)).toBeFocused();
  const oldPortrait = page.getByRole('checkbox', { name: 'Enable block 9' });
  await expect(oldPortrait).toBeChecked();
  await oldPortrait.uncheck();
  await add.click();
  await picker.getByRole('group', { name: 'Disabled' }).getByRole('button', { name: 'Enable block 1' }).click();
  await expect(editSource(1)).toBeFocused();
  await expect(page.getByRole('button', { name: '2 warnings' })).toBeVisible();
  await add.click();
  await expect(picker.getByRole('group', { name: 'In use' }).getByRole('region', { name: pins })
    .getByRole('button', { name: 'Go to #1' })).toBeVisible();
  await expect(picker.getByRole('group', { name: 'Disabled' })).toHaveCount(0);
  await fields.click();
  await desc.getByRole('button', { name: 'Go to #4' }).click();
  await expect(editSource(4)).toBeFocused();
  await editSource(4).click();
  await expect(page.getByRole('option', { name: 'Character description', exact: true })).toHaveAccessibleDescription(
    'Included via #2 Crew dossier, This block (Enabled at #4 Portrait)');
  await expect(page.getByRole('option', { name: 'Messages — conversation turns' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.getByRole('checkbox', { name: 'Enable block 1', exact: true }).uncheck();
  await page.getByRole('tab', { name: 'Action instructions' }).click();
  await page.getByRole('button', { name: '3 warnings' }).click();
  await warning.getByRole('region', { name: pins }).getByRole('button', { name: 'Enable', exact: true }).click();
  await expect(warning.getByRole('listitem')).toHaveCount(2);
  const addPost = warning.getByRole('region', { name: 'Card post-history instructions — card text or fallback' })
    .getByRole('button', { name: 'Add', exact: true });
  await expect(addPost).toBeFocused();
  await addPost.press('Enter');
  await expect(warning.getByRole('listitem')).toHaveCount(1);
  await warning.getByRole('button', { name: 'Add missing fields' }).click();
  await expect(editSource(11)).toBeFocused();
  await expect(page.getByRole('button', { name: /\d+ warnings?$/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  const result: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  const saved = result.prompts.find(prompt => prompt.name === name)!;
  expect(saved.blocks[9]).toMatchObject({ kind: 'marker', marker: 'card_post_history_instructions', enabled: true });
  expect(saved.blocks.slice(0, blocks.length)).toEqual(blocks.map((block, index) => index === 0 ? { ...block, enabled: true } : block));
  expect(saved.blocks[10]).toMatchObject({ kind: 'marker', marker: 'character', fields: ['personality'], enabled: true });
});

test('switches active single-instance marker placements only after the user chooses the replacement', async ({ page, setAppearance }, testInfo) => {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Prompts');
  await page.getByRole('button', { name: 'New prompt', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Alternative placements');
  const enabled = (position: number) => page.getByRole('checkbox', { name: `Enable block ${position}`, exact: true });
  for (const [original, source] of [[7, 'Messages — conversation turns'], [5, 'Summary — saved chat memory']] as const) {
    await enabled(original).uncheck();
    await page.getByRole('button', { name: 'Add marker', exact: true }).click();
    await chooseNewMarker(page, 'Character description', 'Add another');
    const alternative = await page.locator('.prompt-block').count();
    const selector = page.getByRole('combobox', { name: `Marker source for block ${alternative}`, exact: true });
    await selector.click();
    await page.getByRole('option', { name: source, exact: true }).click();
    const markerName = source.split(' — ')[0];
    const switchPlacement = page.getByRole('dialog', { name: `Use #${original} ${markerName} for ${markerName}?`, exact: true });
    await selector.click();
    await expect(page.getByRole('option', { name: source, exact: true })).toHaveAccessibleDescription(
      `This block (Enabled at #${alternative} ${markerName})`);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Add marker', exact: true }).click();
    const placements = page.getByRole('dialog').getByRole('region', { name: source, exact: true });
    await expect(placements.getByRole('button', { name: /^(Add|Enable)/ })).toHaveCount(0);
    await expect(placements.getByRole('button', { name: `Go to #${original}`, exact: true })).toBeVisible();
    await expect(placements.getByRole('button', { name: `Go to #${alternative}`, exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    if (original === 7) {
      for (const theme of themeSchema.options) {
        await setAppearance({ theme });
        await enabled(original).click();
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 820 });
          await switchPlacement.screenshot({ path: testInfo.outputPath(`switch-${theme}-${width}.png`) });
        }
        await page.keyboard.press('Escape');
      }
    }
    await enabled(original).click();
    await expect(enabled(original)).not.toBeChecked({ timeout: 1500 });
    await expect(switchPlacement).toHaveAccessibleDescription(`This will disable #${alternative} ${markerName}.`);
    await switchPlacement.getByRole('button', { name: 'Cancel' }).click();
    await expect(enabled(alternative)).toBeChecked();
    await enabled(original).click();
    await switchPlacement.getByRole('button', { name: 'Switch placement' }).click();
    await expect(enabled(original)).toBeChecked();
    await expect(enabled(alternative)).not.toBeChecked();
  }
  // Reopen the invalid shape an earlier editor could leave in this tab's recovery draft.
  await page.addInitScript(() => {
    const key = 'ore-library-editor-draft';
    const raw = sessionStorage.getItem(key);
    if (!raw) return;
    const draft = JSON.parse(raw) as import('../../src/web/features/library/library-draft').LibraryDraft;
    if (draft.editor.kind !== 'prompts') return;
    for (const block of draft.editor.data.blocks) {
      if (block.kind === 'marker' && block.marker === 'messages') block.enabled = true;
    }
    sessionStorage.setItem(key, JSON.stringify(draft));
  });
  await page.reload();
  await expect(enabled(10)).toBeChecked();
  const saves: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/api/library')) saves.push(request.url());
  });
  await page.getByRole('tab', { name: 'Action instructions' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(enabled(7)).toBeFocused();
  expect(await enabled(7).evaluate(el => (el as HTMLInputElement).validationMessage)).toContain('#7, #10');
  expect(saves).toHaveLength(0);
  await enabled(10).uncheck();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Alternative placements', exact: true })).toBeVisible();
  const result: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  const preset = result.prompts.find(prompt => prompt.name === 'Alternative placements')!;
  for (const marker of ['summary', 'messages']) {
    expect(preset.blocks.filter(block => block.kind === 'marker' && block.marker === marker).map(block => block.enabled)).toEqual([true, false]);
  }
});
