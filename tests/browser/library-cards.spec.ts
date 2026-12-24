import { navigateWorkspace } from './workspace-navigation';
import { expect, type Locator, type Page } from '@playwright/test';
import { themeSchema } from '../../src/shared/appearance';
import type { LibrarySnapshot, PromptPreset } from '../../src/shared/library';
import { newLorebook, newLoreEntry } from '../../src/shared/lorebook';
import { test } from './appearance-test';
import { openLibraryActions, selectLibraryCategory } from './library-card-helpers';

async function login(page: Page) {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
}

async function checkEstimateBesideLabel(textarea: Locator, titleText: string, estimateText: string) {
  const field = textarea.locator('..');
  await textarea.scrollIntoViewIfNeeded();
  const estimateLabel = field.getByText(estimateText, { exact: true });
  await expect(estimateLabel).toBeVisible();
  const title = await field.getByText(titleText, { exact: true }).boundingBox();
  const estimate = await estimateLabel.boundingBox();
  const input = await textarea.boundingBox();
  if (!title || !estimate || !input) throw new Error('Missing editor label, field or estimate');
  const gap = estimate.x - title.x - title.width;
  expect(gap).toBeGreaterThan(0);
  expect(gap).toBeLessThanOrEqual(12);
  expect(estimate.y + estimate.height).toBeLessThan(input.y);
  return field;
}

test('prompt editor estimates draft blocks and the Library card counts enabled text after saving', async ({ page, setAppearance }, testInfo) => {
  await login(page);
  const longName = 'Non-Player Character Continuity and Behavior Across the Entire Voyage and Every Scene';
  const prompt: PromptPreset = {
    name: 'Ferry prompt',
    blocks: [
      { id: 'greeting', name: 'Greeting', kind: 'text', role: 'system', enabled: true, text: 'Hello world!' },
      { id: 'instruction', name: 'Instruction', kind: 'text', role: 'user', enabled: true, text: 'You are helpful.' },
      { id: 'picture', name: 'Picture', kind: 'text', role: 'system', enabled: true, text: '![Ferry](/ferry.png)' },
      { id: 'disabled', name: longName, kind: 'text', role: 'system', enabled: false, text: 'Hello world!\n'.repeat(400).trimEnd() },
      { id: 'card', name: 'Card instructions', kind: 'marker', role: 'system', enabled: true, marker: 'card_system_prompt', fallback: 'Follow the captain.' },
    ],
    openingInstruction: 'The ferry arrives at dawn.',
  };
  for (const data of [prompt, { name: 'Blank prompt', blocks: [{ ...prompt.blocks[0], kind: 'text', text: '' }] }]) {
    const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
    const response = await page.request.post('/api/library', {
      headers: { Origin: 'http://127.0.0.1:4173' }, data: { kind: 'prompts', revision: library.revision, data },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }

  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Prompts');
  const card = (name: string) => page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
  const ferry = card(prompt.name);
  const estimate = ferry.getByText('5 blocks, ≈ 7 tok.', { exact: true });
  await expect(estimate).toBeVisible();
  await expect(card('Blank prompt').getByText('1 block, ≈ 0 tok.', { exact: true })).toBeVisible();
  for (const theme of themeSchema.options) {
    await setAppearance({ theme });
    for (const width of [1280, 801, 800, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const bounds = await estimate.boundingBox();
      const actions = await ferry.getByRole('button', { name: 'Actions for Ferry prompt', exact: true }).boundingBox();
      if (!bounds || !actions) throw new Error('Missing prompt card estimate or actions');
      expect(bounds.x + bounds.width).toBeLessThan(actions.x);
      if (width === 1280 || width === 390) {
        await ferry.screenshot({ path: testInfo.outputPath(`prompt-card-${theme}-${width}.png`) });
      }
    }
  }

  await ferry.getByRole('button', { name: prompt.name, exact: true }).click();
  const block = (number: number) => page.getByRole('region', { name: `Prompt block ${number}`, exact: true });
  const first = block(1);
  const firstExpand = first.getByRole('button', { name: /Expand block 1$/ });
  await expect(firstExpand).toHaveAccessibleDescription(/≈ 3 tok\./);
  const pictureExpand = block(3).getByRole('button', { name: /Expand block 3$/ });
  await pictureExpand.scrollIntoViewIfNeeded();
  await expect(pictureExpand).toHaveAccessibleDescription(/≈ 0 tok\./);
  await expect(block(5).getByText(/≈ \d+ tok\./).filter({ visible: true })).toHaveCount(0);
  await firstExpand.click();
  const blockText = first.getByRole('textbox', { name: 'Block text', exact: true });
  await expect(blockText).toHaveAccessibleDescription('≈ 3 tok.');
  for (const width of [1014, 1015, 1101, 1440]) {
    await page.setViewportSize({ width, height: 860 });
    const name = first.getByRole('textbox', { name: 'Block name', exact: true });
    await name.fill('The night of the storm — At the top of the tower');
    const available = (await blockText.boundingBox())!;
    const field = (await name.boundingBox())!;
    expect(field.width, 'expanded block name at ' + width).toBeGreaterThanOrEqual(available.width - 2);
    expect(await name.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await name.fill('Greeting');
  }
  await blockText.fill('Привет, мир! Мира хранит ключ.\n![Ferry](/ferry.png)');
  await expect(blockText).toHaveAccessibleDescription('≈ 11 tok.');
  await first.getByRole('checkbox').uncheck();
  await expect(blockText).toHaveAccessibleDescription('≈ 11 tok.');
  for (const theme of themeSchema.options) {
    await setAppearance({ theme });
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const field = await checkEstimateBesideLabel(blockText, 'Block text', '≈ 11 tok.');
      if (width !== 320) await field.screenshot({ path: testInfo.outputPath(`prompt-text-${theme}-${width}.png`) });
    }
  }
  await first.getByRole('button', { name: /Collapse block 1$/ }).press('Enter');
  await expect(firstExpand).toHaveAccessibleDescription(/≈ 11 tok\./);
  const longBlock = block(4);
  const longExpand = longBlock.getByRole('button', { name: /Expand block 4$/ });
  for (const theme of themeSchema.options) {
    await setAppearance({ theme });
    const widths = theme === 'dark' ? [1280, 1015, 1014, 390, 320] : [1280, 390, 320];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await firstExpand.scrollIntoViewIfNeeded();
      await expect(firstExpand).toHaveAccessibleDescription(/≈ 11 tok\./);
      await longExpand.scrollIntoViewIfNeeded();
      await expect(longExpand).toHaveAccessibleDescription(/≈ 1,200 tok\./);
      const estimate = first.getByText('≈ 11 tok.', { exact: true }).filter({ visible: true });
      const longEstimate = longBlock.getByText('≈ 1,200 tok.', { exact: true }).filter({ visible: true });
      await expect(estimate).toHaveCount(1);
      const wide = width >= 1015;
      const name = wide ? first.getByRole('textbox', { name: 'Block name', exact: true }) : first.getByText('Greeting', { exact: true });
      const longTitle = wide ? longBlock.getByRole('textbox', { name: 'Block name', exact: true }) : longBlock.getByText(longName, { exact: true });
      const nameBounds = await name.boundingBox();
      const longTitleBounds = await longTitle.boundingBox();
      const estimateBounds = await estimate.boundingBox();
      const longEstimateBounds = await longEstimate.boundingBox();
      if (!nameBounds || !longTitleBounds || !estimateBounds || !longEstimateBounds) throw new Error('Missing collapsed block name or estimate');
      const gap = estimateBounds.x - nameBounds.x - nameBounds.width;
      expect(gap).toBeGreaterThan(0);
      expect(gap).toBeLessThanOrEqual(12);
      expect(estimateBounds.x + estimateBounds.width).toBeCloseTo(longEstimateBounds.x + longEstimateBounds.width);
      if (wide) {
        expect(nameBounds.width).toBeCloseTo(longTitleBounds.width);
        expect(estimateBounds.width).toBeCloseTo(longEstimateBounds.width);
      } else {
        await expect(longExpand).toHaveAccessibleName(`${longName} Expand block 4`);
        await expect(longTitle).toHaveCSS('mask-image', /linear-gradient/);
        await expect(name).toHaveCSS('mask-image', 'none');
        expect(longTitleBounds.height).toBeCloseTo(nameBounds.height);
      }
      if (width === 1280 || width === 390) {
        await first.screenshot({ path: testInfo.outputPath(`prompt-collapsed-short-${theme}-${width}.png`) });
        await longBlock.screenshot({ path: testInfo.outputPath(`prompt-collapsed-long-${theme}-${width}.png`) });
      }
    }
  }
  await page.emulateMedia({ forcedColors: 'active' });
  const longTitle = longBlock.getByText(longName, { exact: true });
  await expect(longTitle).toHaveCSS('mask-image', 'none');
  await expect(longTitle).toHaveCSS('text-overflow', 'ellipsis');
  await page.emulateMedia({ forcedColors: null });
  await page.setViewportSize({ width: 1280, height: 900 });
  await first.getByRole('button', { name: 'Move block 1 down', exact: true }).click();
  await expect(block(2).getByRole('textbox', { name: 'Block name', exact: true })).toHaveValue('Greeting');
  await expect(block(2).getByRole('button', { name: 'Expand block 2', exact: true })).toHaveAccessibleDescription('≈ 11 tok.');
  await expect(first.getByRole('button', { name: 'Expand block 1', exact: true })).toHaveAccessibleDescription('≈ 4 tok.');
  await block(2).getByRole('button', { name: 'Move block 2 up', exact: true }).click();
  await page.setViewportSize({ width: 320, height: 900 });
  await block(2).getByRole('button', { name: /Expand block 2$/ }).click();
  const secondText = block(2).getByRole('textbox', { name: 'Block text', exact: true });
  await secondText.scrollIntoViewIfNeeded();
  await expect(secondText).toHaveAccessibleDescription('≈ 4 tok.');
  await block(5).getByRole('button', { name: /Expand block 5$/ }).click();
  await expect(block(5).getByRole('textbox', { name: 'Fallback text', exact: true })).toBeVisible();
  await expect(block(5).getByText(/≈ \d+ tok\./)).toHaveCount(0);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(ferry.getByText('5 blocks, ≈ 4 tok.', { exact: true })).toBeVisible();

  await navigateWorkspace(page, 'Settings');
  await page.getByRole('button', { name: 'Interface', exact: true }).click();
  await page.getByRole('combobox', { name: 'Interface language', exact: true }).click();
  await page.getByRole('option', { name: 'Русский', exact: true }).click();
  await navigateWorkspace(page, 'Библиотека');
  await expect(ferry.getByText('5 блоков, ≈ 4 ток.', { exact: true })).toBeVisible();
  await ferry.getByRole('button', { name: prompt.name, exact: true }).click();
  const savedBlock = page.getByRole('region', { name: 'Блок промпта 1', exact: true });
  const savedExpand = savedBlock.getByRole('button', { name: /Развернуть блок 1$/ });
  await expect(savedExpand).toHaveAccessibleDescription(/≈ 11 ток\./);
  await savedExpand.click();
  const savedText = savedBlock.getByRole('textbox', { name: 'Текст блока', exact: true });
  await savedText.scrollIntoViewIfNeeded();
  await expect(savedText).toHaveValue('Привет, мир! Мира хранит ключ.\n![Ferry](/ferry.png)');
  await expect(savedText).toHaveAccessibleDescription('≈ 11 ток.');
});

test('Character and Persona cards keep estimates on the title row and update after saving', async ({ page, setAppearance }, testInfo) => {
  await login(page);
  const description = Array.from({ length: 10 }, () => 'The ferry arrived before dawn.').join('\n');
  const characterName = 'Mara Vale';
  const titleComment = 'Harbor archivist keeping the ferry records';
  const characterLabel = `${characterName} — ${titleComment}`;
  const personaName = 'Rowan Finch';
  for (const [kind, data] of [
    ['characters', {
      name: characterName, titleComment, description, personality: 'Hello world!', scenario: 'You are helpful.',
      first_mes: 'The moon was high when the ferryman knocked.', alternate_greetings: ['Do you have the letter?'],
      mes_example: `${'Hello world!\n'.repeat(1_000)}![Portrait](/portrait.png)`, system_prompt: 'Follow the captain.',
    }],
    ['personas', { name: personaName, description }],
  ] as const) {
    const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
    const response = await page.request.post('/api/library', {
      headers: { Origin: 'http://127.0.0.1:4173' },
      data: { kind, revision: library.revision, data },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await navigateWorkspace(page, 'Libraries');
  const card = (name: string) => page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
  const characterCard = card(characterLabel);
  const personaCard = card(personaName);
  const measure = (record: Locator) => record.evaluate(element => {
    const body = element.querySelector('.library-card-body');
    const title = element.querySelector('h2');
    const preview = element.querySelector('.library-card-description');
    const picture = element.querySelector('.picture-square');
    if (!body || !title || !preview) throw new Error('Missing participant preview');
    const bounds = preview.getBoundingClientRect();
    const pictureBounds = picture?.getBoundingClientRect();
    return {
      style: {
        height: element.getBoundingClientRect().height,
        radius: getComputedStyle(element).borderRadius,
        padding: getComputedStyle(body).padding,
        titleSize: getComputedStyle(title).fontSize,
        descriptionLineHeight: getComputedStyle(preview).lineHeight,
        previewHeight: bounds.height,
      },
      width: bounds.width,
      pictureWidth: pictureBounds?.width ?? 0,
      pictureHeight: pictureBounds?.height ?? 0,
      clipped: preview.scrollHeight > preview.clientHeight,
    };
  });
  async function checkPlacement(record: Locator, estimate: string) {
    const bounds = await record.boundingBox();
    const heading = await record.getByRole('heading').boundingBox();
    const tokens = await record.getByText(estimate, { exact: true }).boundingBox();
    const menu = await record.getByRole('button', { name: /^Actions for / }).boundingBox();
    const preview = await record.locator('.library-card-description').boundingBox();
    if (!bounds || !heading || !tokens || !menu || !preview) throw new Error('Missing participant card content');
    expect(heading.width).toBeGreaterThan(50);
    expect(tokens.x).toBeGreaterThanOrEqual(heading.x + heading.width);
    expect(tokens.x + tokens.width).toBeLessThan(menu.x);
    expect(menu.x + menu.width).toBeLessThan(bounds.x + bounds.width);
    expect(tokens.y).toBeGreaterThanOrEqual(heading.y);
    expect(tokens.y + tokens.height).toBeLessThanOrEqual(heading.y + heading.height);
    expect(preview.y - heading.y - heading.height).toBeCloseTo(8);
  }
  for (const theme of themeSchema.options) {
    await setAppearance({ theme });
    const widths = theme === 'dark' ? [1280, 875, 874, 801, 800, 390, 320] : [1280, 390, 320];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 844 });
      await selectLibraryCategory(page, 'Characters');
      await checkPlacement(characterCard, '≈ 3,070 tok.');
      const character = await measure(characterCard);
      if (width === 1280 || width === 320) {
        await characterCard.screenshot({ path: testInfo.outputPath(`character-card-${theme}-${width}.png`) });
      }
      await selectLibraryCategory(page, 'Personas');
      await checkPlacement(personaCard, '≈ 63 tok.');
      const persona = await measure(personaCard);
      if (width === 1280 || width === 320) {
        await personaCard.screenshot({ path: testInfo.outputPath(`persona-card-${theme}-${width}.png`) });
      }
      expect(persona.style).toEqual(character.style);
      expect(character.pictureWidth).toBeGreaterThan(0);
      expect(character.pictureHeight).toBeCloseTo(character.pictureWidth);
      expect(persona.pictureWidth).toBe(0);
      expect(persona.width - character.width).toBeGreaterThanOrEqual(character.pictureWidth);
      expect(persona.clipped).toBe(true);
    }
  }

  await selectLibraryCategory(page, 'Characters');
  await characterCard.getByRole('button', { name: characterLabel, exact: true }).press('Enter');
  await page.getByRole('textbox', { name: 'Personality', exact: true }).clear();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(characterCard.getByText('≈ 3,067 tok.', { exact: true })).toBeVisible();

  await selectLibraryCategory(page, 'Personas');
  await personaCard.getByRole('button', { name: personaName, exact: true }).click();
  const personaDescription = page.getByRole('textbox', { name: 'Persona description', exact: true });
  await expect(personaDescription).toHaveValue(description);
  await personaDescription.fill('![Portrait](/portrait.png)');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(personaCard.getByText('≈ 3 tok.', { exact: true })).toBeVisible();

  await navigateWorkspace(page, 'Settings');
  await page.getByRole('button', { name: 'Interface', exact: true }).click();
  await page.getByRole('combobox', { name: 'Interface language', exact: true }).click();
  await page.getByRole('option', { name: 'Русский', exact: true }).click();
  await navigateWorkspace(page, 'Библиотека');
  await expect(personaCard.getByText('≈ 3 ток.', { exact: true })).toBeVisible();
});

test('Character and Persona editors estimate individual draft fields before saving', async ({ page, setAppearance }, testInfo) => {
  await login(page);
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Characters');
  await page.getByRole('button', { name: 'New character', exact: true }).click();
  const field = (name: string) => page.getByRole('textbox', { name, exact: true });
  async function checkCount(name: string, value: string, tokens: number) {
    const editor = field(name);
    await editor.fill(value);
    await expect(editor).toHaveAccessibleDescription(new RegExp(`≈ ${tokens} tok\\.`));
  }
  await checkCount('Name', '  Hello world!  ', 3);
  await checkCount('Character description', '![Portrait](/portrait.png)', 0);
  await checkCount('Personality', 'You are helpful.', 4);
  await checkCount('Scenario', 'Hello world!', 3);
  await checkCount('Example dialogue', 'Привет, мир! Мира хранит ключ.', 11);
  await field('Character description').fill('Hello world!');
  await checkCount('Character description', 'You are helpful.', 4);

  await page.getByText('Card instructions', { exact: true }).click();
  await checkCount('Card system prompt', 'Hello world!', 3);
  await checkCount('Card post-history instructions', 'You are helpful.', 4);
  await checkCount('Character depth note', 'Hello world!', 3);
  await page.getByRole('tab', { name: 'Greetings', exact: true }).click();
  await checkCount('Greeting', 'Hello world!', 3);
  await page.getByRole('button', { name: 'Add alternate greeting', exact: true }).click();
  await checkCount('Alternate greeting 1', 'You are helpful.', 4);
  await page.getByRole('button', { name: 'Remove alternate greeting 1', exact: true }).click();
  await page.getByRole('button', { name: 'Add alternate greeting', exact: true }).click();
  await expect(field('Alternate greeting 1')).toHaveAccessibleDescription('≈ 0 tok.');

  await page.getByRole('tab', { name: 'Profile', exact: true }).click();
  for (const theme of themeSchema.options) {
    await setAppearance({ theme });
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const label = await checkEstimateBesideLabel(field('Character description'), 'Character description', '≈ 4 tok.');
      if (width !== 320) await label.screenshot({ path: testInfo.outputPath(`character-field-${theme}-${width}.png`) });
    }
  }
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const savedCard = (category: 'Characters' | 'Personas') => page.getByRole('region', { name: category, exact: true })
    .getByRole('article').filter({ has: page.getByRole('heading', { name: 'Hello world!', exact: true }) });
  await expect(savedCard('Characters').getByText('≈ 25 tok.', { exact: true })).toBeVisible();

  await selectLibraryCategory(page, 'Personas');
  await page.getByRole('button', { name: 'New persona', exact: true }).click();
  for (const theme of themeSchema.options) {
    await setAppearance({ theme });
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await checkCount('Name', 'Hello world!', 3);
      await checkCount('Persona description', 'You are helpful.', 4);
      const label = await checkEstimateBesideLabel(field('Persona description'), 'Persona description', '≈ 4 tok.');
      await label.screenshot({ path: testInfo.outputPath(`persona-field-${theme}-${width}.png`) });
    }
  }
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(savedCard('Personas').getByText('≈ 7 tok.', { exact: true })).toBeVisible();
});

test('lorebook cards keep counts and actions visible beside clipped descriptions', async ({ page, setAppearance }, testInfo) => {
  await login(page);
  const entry = { ...newLoreEntry('active'), name: 'Harbor bell', content: 'The harbor bell is bronze.', keys: ['bell'] };
  for (const data of [
    { ...newLorebook(), name: 'Card preview notebook', entries: [] },
    { ...newLorebook(), name: 'Card preview registry', entries: [entry] },
    { ...newLorebook(), name: 'Card preview almanac', entries: [entry, { ...entry, id: 'inactive', enabled: false }],
      description: 'The harbor district includes warehouses, guild halls, and the old ferry steps.\n'.repeat(8) },
  ]) {
    const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
    const response = await page.request.post('/api/library', {
      headers: { Origin: 'http://127.0.0.1:4173' },
      data: { kind: 'lorebooks', revision: library.revision, data },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Lorebooks');
  await page.getByRole('searchbox', { name: 'Search lorebooks', exact: true }).fill('Card preview');
  const panel = page.getByRole('region', { name: 'Lorebooks', exact: true });
  const card = (name: string) => panel.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
  const almanac = card('Card preview almanac');
  const notebook = card('Card preview notebook');
  const enabled = almanac.getByText('1 of 2 enabled', { exact: true });
  await expect(card('Card preview registry').getByText('1 entry', { exact: true })).toBeVisible();
  await expect(notebook.getByText('0 entries', { exact: true })).toBeVisible();
  for (const theme of ['dark', 'light', 'midnight-black'] as const) {
    await setAppearance({ theme });
    for (const width of [1280, 801, 800, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(enabled).toBeVisible();
      const shortCard = await notebook.boundingBox();
      const more = await notebook.getByRole('button', { name: 'Actions for Card preview notebook', exact: true }).boundingBox();
      const description = await almanac.locator('.library-card-description').boundingBox();
      const count = await enabled.boundingBox();
      if (!shortCard || !more || !description || !count) throw new Error('Missing card content');
      expect(more.height).toBeGreaterThanOrEqual(44);
      expect(more.y).toBeGreaterThan(shortCard.y);
      expect(more.y + more.height).toBeLessThan(shortCard.y + shortCard.height);
      expect(count.y).toBeGreaterThanOrEqual(description.y + description.height);
      if (width === 1280 || width === 390) {
        await page.screenshot({ path: testInfo.outputPath(`lorebook-cards-${theme}-${width}.png`) });
      }
    }
  }
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('button', { name: 'Interface', exact: true }).click();
  await page.getByRole('combobox', { name: 'Interface language', exact: true }).click();
  await page.getByRole('option', { name: 'Русский', exact: true }).click();
  await navigateWorkspace(page, 'Библиотека');
  await expect(page.getByRole('article').filter({ hasText: 'Card preview almanac' })).toContainText('Включено: 1 из 2');
  await expect(page.getByRole('article').filter({ hasText: 'Card preview registry' })).toContainText('1 запись');
  await expect(page.getByRole('article').filter({ hasText: 'Card preview notebook' })).toContainText('0 записей');
});

test('card surfaces open editors and floating actions flip, dismiss, and retain keyboard access', async ({ page }, testInfo) => {
  await login(page);
  for (let index = 0; index < 14; index++) {
    const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
    const response = await page.request.post('/api/library', {
      headers: { Origin: 'http://127.0.0.1:4173' },
      data: { kind: 'personas', revision: library.revision, data: { name: `Floating actions ${index}`, description: 'A library preview.\n'.repeat(10) } },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Personas');
  const panel = page.getByRole('region', { name: 'Personas', exact: true });
  const card = panel.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Floating actions 6', exact: true }) });
  const more = card.getByRole('button', { name: 'Actions for Floating actions 6', exact: true });
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const scroller = width > 800 ? panel : page.locator('main.library-layout');
    await card.scrollIntoViewIfNeeded();
    for (const placement of ['below', 'above']) {
      const header = await panel.locator('header').boundingBox();
      const desired = placement === 'above' ? 820 : (header?.y ?? 0) + (header?.height ?? 0) + 30;
      const rect = await more.boundingBox();
      if (!rect) throw new Error('Missing action trigger');
      await scroller.evaluate((node, delta) => { node.scrollTop += delta; }, rect.y - desired);
      const menu = await openLibraryActions(page, card);
      const anchor = await more.boundingBox();
      const popup = await menu.boundingBox();
      if (!anchor || !popup) throw new Error('Missing menu bounds');
      if (placement === 'above') expect(popup.y + popup.height).toBeLessThan(anchor.y);
      else expect(popup.y).toBeGreaterThan(anchor.y + anchor.height);
      await expect(menu.getByRole('menuitem', { name: 'Duplicate', exact: true })).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(menu.getByRole('menuitem', { name: 'Export', exact: true })).toBeFocused();
      await page.keyboard.press('End');
      await expect(menu.getByRole('menuitem', { name: 'Delete', exact: true })).toBeFocused();
      await page.screenshot({ path: testInfo.outputPath(`menu-${placement}-${width}.png`) });
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(more).not.toBeFocused();
    }
    await more.press('Space');
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(more).toBeFocused();
    await more.press('Space');
    await expect(page.getByRole('menu')).toBeVisible();
    await scroller.evaluate(node => { node.scrollTop += 20; });
    await expect(page.getByRole('menu')).toHaveCount(0);
    await openLibraryActions(page, card);
    await page.mouse.wheel(0, -30);
    await expect(page.getByRole('menu')).toHaveCount(0);
    await openLibraryActions(page, card);
    await page.getByRole('searchbox', { name: 'Search personas', exact: true }).click();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(card).toBeVisible();
    // Clicking the clipped preview text should still open the editor.
    const cardBox = await card.boundingBox();
    const previewBox = await card.locator('.library-card-description').boundingBox();
    if (!cardBox || !previewBox) throw new Error('Missing card preview bounds');
    await card.click({ position: { x: previewBox.x - cardBox.x + 4, y: previewBox.y - cardBox.y + 8 } });
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Floating actions 6');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await card.getByRole('heading').getByRole('button').press('Enter');
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Floating actions 6');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
});
