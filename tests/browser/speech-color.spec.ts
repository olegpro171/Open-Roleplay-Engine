import { navigateWorkspace } from './workspace-navigation';
import { selectLibraryCategory } from './library-card-helpers';
import { test } from './appearance-test';
import { expect, type Page } from '@playwright/test';
import type { LibrarySnapshot } from '../../src/shared/library';
import type { ChatSnapshot } from '../../src/shared/contracts';
import type { AppearanceStatus } from '../../src/shared/appearance';

async function chooseColor(page: Page, label: string, color: string, expectedFailure?: string) {
  await page.getByRole('button', { name: label, exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Choose color', exact: true });
  await picker.getByRole('textbox', { name: 'Hex color', exact: true }).fill(color);
  await picker.getByRole('button', { name: label.startsWith('Default ') ? 'Close' : 'Apply color', exact: true }).click();
  await expect(picker).toHaveCount(0);
  if (expectedFailure) await expect(page.getByRole('alert').filter({ hasText: expectedFailure })).toBeVisible();
}

for (const width of [1440, 390]) test(`saves speech colors from both editors and updates existing chat presentation at ${width}px`, async ({ page, setAppearance }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/');
  await setAppearance({ theme: 'dark', characterSpeechColor: null, personaSpeechColor: null, chatTextScale: 100 });
  const library = (): Promise<LibrarySnapshot> => page.request.get('/api/library').then(response => response.json());
  const name = `Speech colors ${width}`;
  await navigateWorkspace(page, 'Libraries');
  for (const kind of ['character', 'persona'] as const) {
    await selectLibraryCategory(page, kind === 'character' ? 'Characters' : 'Personas');
    await page.getByRole('button', { name: `New ${kind}`, exact: true }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    const color = page.getByRole('button', { name: 'Speech color', exact: true });
    await expect(color).toHaveText('Default');
    await expect(color).toHaveAccessibleDescription('Default');
    await color.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`${kind}-color-unset-editor.png`), fullPage: true });
    const custom = kind === 'character' ? '#eeaa88' : '#88cc99';
    await chooseColor(page, 'Speech color', custom);
    await expect(color).toHaveText(custom.toUpperCase());
    expect(await color.evaluate(node => {
      const button = node.getBoundingClientRect();
      const last = node.lastElementChild!.getBoundingClientRect();
      const style = getComputedStyle(node);
      return Math.abs(button.right - last.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth));
    })).toBeLessThan(1);
    await color.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`${kind}-color-editor.png`), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  }
  const savedLibrary = await library();
  const character = savedLibrary.characters.find(item => item.name === name);
  const persona = savedLibrary.personas.find(item => item.name === name);
  if (!character || !persona) throw new Error('Missing colored records');
  expect(character.speechColor).toBe('#eeaa88');
  expect(persona.speechColor).toBe('#88cc99');
  const headers = { Origin: 'http://127.0.0.1:4173' };
  const created = await page.request.post('/api/chats', { headers, data: { title: name, targetInputTokens: 32000, connectionId: null, promptId: 'default', characterId: character.id, personaId: persona.id } });
  expect(created.ok(), await created.text()).toBe(true);
  const { id } = await created.json();
  const state = (): Promise<ChatSnapshot> => page.request.get(`/api/chats/${id}`).then(response => response.json());
  const replaced = await page.request.put(`/api/__test/transcripts/${id}`, { headers, data: { revision: (await state()).revision, turns: [{ user: 'I ask "Ready?"', assistant: 'She replies "Yes."\n— Привет!', complete: true }] } });
  expect(replaced.ok(), await replaced.text()).toBe(true);
  await page.evaluate(chatId => localStorage.setItem('roleplay-chat', chatId), id);
  await page.reload();
  const userSpeech = page.locator('.part.user .direct-speech');
  const assistantSpeech = page.locator('.part.assistant .direct-speech');
  await expect(userSpeech).toHaveCSS('color', 'rgb(136, 204, 153)');
  await expect(assistantSpeech.first()).toHaveCSS('color', 'rgb(238, 170, 136)');
  const before = await state();

  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Characters');
  await page.getByRole('button', { name: `${name}`, exact: true }).click();
  await expect(page.getByRole('button', { name: 'Speech color', exact: true })).toContainText('#EEAA88');
  await chooseColor(page, 'Speech color', '#cc99ff');
  await page.route(`**/api/library/${character.id}`, route => route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ message: 'Synthetic save rejection.' }) }), { times: 1 });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert').first()).toContainText('Synthetic save rejection.');
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByRole('button', { name: 'Speech color', exact: true })).toContainText('#CC99FF');
  expect((await library()).characters.find(item => item.id === character.id)?.speechColor).toBe('#eeaa88');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await navigateWorkspace(page, 'Story');
  await expect(assistantSpeech.first()).toHaveCSS('color', 'rgb(204, 153, 255)');
  await expect(userSpeech).toHaveCSS('color', 'rgb(136, 204, 153)');
  expect(await state()).toEqual(before);
  await page.reload();
  await expect(assistantSpeech.first()).toHaveCSS('color', 'rgb(204, 153, 255)');
  await page.screenshot({ path: testInfo.outputPath('speech-colors-chat.png'), fullPage: true });
  const current = await state();
  const deselected = await page.request.put(`/api/chats/${id}/selections`, { headers, data: { revision: current.revision, settings: { title: name, targetInputTokens: 32000, connectionId: null, promptId: 'default', characterId: null, personaId: null } } });
  expect(deselected.ok(), await deselected.text()).toBe(true);
  await page.reload();
  await expect(assistantSpeech.first()).toHaveCSS('color', 'rgb(228, 170, 127)');
  await expect(userSpeech).toHaveCSS('color', 'rgb(168, 201, 240)');
});

for (const width of [1440, 390]) test(`uses app defaults for unset cards and clears overrides safely at ${width}px`, async ({ page, context, setAppearance }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/');
  const baseline = await setAppearance({ theme: 'dark', characterSpeechColor: null, personaSpeechColor: null, chatTextScale: 100 });
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  const headers = { Origin: 'http://127.0.0.1:4173' };
  const library = (): Promise<LibrarySnapshot> => page.request.get('/api/library').then(response => response.json());
  const appearance = (): Promise<AppearanceStatus> => page.request.get('/api/application/appearance').then(response => response.json());
  const name = `Default colors ${width}`;
  // Populate optional prompt fields so opening the editor adds no normalization changes.
  const createdCharacter = await page.request.post('/api/library', { headers, data: { kind: 'characters', revision: (await library()).revision, data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', alternate_greetings: [], system_prompt: '', post_history_instructions: '', depth_prompt: { prompt: '', role: 'system', depth: 2 }, speechColor: '#cc99ff' } } });
  expect(createdCharacter.ok(), await createdCharacter.text()).toBe(true);
  const character = await createdCharacter.json();
  const createdPersona = await page.request.post('/api/library', { headers, data: { kind: 'personas', revision: (await library()).revision, data: { name, description: '' } } });
  expect(createdPersona.ok()).toBe(true);
  const persona = await createdPersona.json();
  const createdChat = await page.request.post('/api/chats', { headers, data: { title: name, targetInputTokens: 32000, connectionId: null, promptId: 'default', characterId: character.id, personaId: persona.id } });
  expect(createdChat.ok()).toBe(true);
  const { id } = await createdChat.json();
  const state = (): Promise<ChatSnapshot> => page.request.get(`/api/chats/${id}`).then(response => response.json());
  const replaced = await page.request.put(`/api/__test/transcripts/${id}`, { headers, data: { revision: (await state()).revision, turns: [{ user: '"Ready?"', assistant: '"Yes."', complete: true }] } });
  expect(replaced.ok()).toBe(true);
  await page.evaluate(chatId => localStorage.setItem('roleplay-chat', chatId), id);
  await page.route('**/api/application/appearance', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Synthetic appearance load failure.' }) }));
  await page.reload();
  const review = page.getByRole('button', { name: 'Application warnings', exact: true });
  await review.click();
  const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
  await expect(warning).toContainText('Synthetic appearance load failure.');
  await expect(page.locator('.part.user .direct-speech')).toHaveCSS('color', 'rgb(168, 201, 240)');
  await page.unroute('**/api/application/appearance');
  await warning.getByRole('button', { name: 'Retry loading', exact: true }).click();
  await expect(warning).toHaveCount(0);
  await expect(review).toHaveCount(0);
  const observer = await context.newPage();
  await observer.setViewportSize({ width, height: 900 });
  await observer.goto('/');
  const before = await state();
  const composer = observer.getByLabel('Your next turn');
  const draft = 'Mira watches the lantern while Leon searches for the key. '.repeat(3);
  await composer.fill(draft);
  try {
    await navigateWorkspace(page, 'Settings');
    const settings = page.getByRole('region', { name: 'Chat appearance', exact: true });
    await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Chats & presets', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Chats & presets', exact: true })).toBeFocused();
    const slider = settings.getByRole('slider', { name: 'Chat text size', exact: true });
    const preview = settings.getByRole('region', { name: 'Chat text preview' });
    const userPreview = preview.locator('.part.user .chat-markdown');
    const assistantPreview = preview.locator('.part.assistant .chat-markdown');
    const userSpeech = userPreview.locator('.direct-speech');
    const assistantSpeech = assistantPreview.locator('.direct-speech');
    await expect(userSpeech).toHaveCSS('color', 'rgb(168, 201, 240)');
    await expect(assistantSpeech).toHaveCSS('color', 'rgb(228, 170, 127)');
    const colorButton = settings.getByRole('button', { name: 'Default character speech color', exact: true });
    const buttonFontSize = await colorButton.evaluate(element => getComputedStyle(element).fontSize);
    await expect(slider).toHaveValue('100');
    await slider.focus();
    await slider.press('Home');
    for (const [scale, pixels] of [[90, 13.5], [100, 15], [110, 16.5], [120, 18]]) {
      await expect(slider).toHaveValue(String(scale));
      for (const message of [userPreview, assistantPreview]) {
        await expect(message).toHaveCSS('font-size', `${pixels}px`);
        await expect(message).toHaveCSS('line-height', `${Number((pixels * 1.85).toFixed(3))}px`);
      }
      await expect(composer).toHaveCSS('font-size', `${16 * scale / 100}px`);
      await expect(composer).toHaveValue(draft);
      await expect.poll(() => composer.evaluate(field => field.scrollHeight <= field.clientHeight + 1)).toBe(true);
      if (scale < 120) await slider.press('ArrowRight');
    }
    await expect(colorButton).toHaveCSS('font-size', buttonFontSize);
    await expect(observer.locator('.part.user .chat-markdown')).toHaveCSS('font-size', '18px');
    await observer.screenshot({ path: testInfo.outputPath('scaled-composer.png'), fullPage: true });
    await page.route('**/api/application/appearance', route => route.request().method() === 'PUT'
      ? route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ message: 'Synthetic appearance save failure.' }) }) : route.continue());
    const failure = 'Synthetic appearance save failure.';
    await chooseColor(page, 'Default character speech color', '#eeaa88', failure);
    await expect(assistantSpeech).toHaveCSS('color', 'rgb(238, 170, 136)');
    await expect(userSpeech).toHaveCSS('color', 'rgb(168, 201, 240)');
    await chooseColor(page, 'Default persona speech color', '#88cc99', failure);
    await expect(page.getByRole('button', { name: 'Default persona speech color', exact: true })).toContainText('#88CC99');
    expect((await appearance()).settings).toEqual({ ...baseline.settings, chatTextScale: 120 });
    await expect(slider).toHaveValue('120');
    await expect(userSpeech).toHaveCSS('color', 'rgb(136, 204, 153)');
    await expect(assistantSpeech).toHaveCSS('color', 'rgb(238, 170, 136)');
    await page.unroute('**/api/application/appearance');
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(observer.locator('.part.user .chat-markdown')).toHaveCSS('font-size', '18px');
    await expect(observer.locator('.part.assistant .chat-markdown')).toHaveCSS('font-size', '18px');
    await expect(observer.locator('.part.user .direct-speech')).toHaveCSS('color', 'rgb(136, 204, 153)');
    await expect(observer.locator('.part.assistant .direct-speech')).toHaveCSS('color', 'rgb(204, 153, 255)');
    await preview.screenshot({ path: testInfo.outputPath('custom-color-preview.png') });
    await settings.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('chat-appearance.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    // External saves refresh automatically, including after closing an instant color editor.
    await chooseColor(page, 'Default persona speech color', '#ffffff');
    await page.getByRole('button', { name: 'Default persona speech color', exact: true }).click();
    await page.getByRole('dialog', { name: 'Choose color', exact: true }).getByRole('textbox', { name: 'Hex color', exact: true }).fill('#f2b8c6');
    const currentAppearance = await appearance();
    const external = await page.request.put('/api/application/appearance', { headers, data: { revision: currentAppearance.revision, settings: { characterSpeechColor: '#eeaa88', personaSpeechColor: '#99bbdd' } } });
    expect(external.ok()).toBe(true);
    await expect(page.getByRole('dialog', { name: 'Choose color', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog').getByRole('textbox', { name: 'Hex color', exact: true })).toHaveValue('#f2b8c6');
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Default persona speech color', exact: true })).toContainText('#99BBDD');
    await expect(observer.locator('.part.user .direct-speech')).toHaveCSS('color', 'rgb(153, 187, 221)');

    await navigateWorkspace(page, 'Libraries');
    for (const kind of ['character', 'persona'] as const) {
      await selectLibraryCategory(page, kind === 'character' ? 'Characters' : 'Personas');
      if (kind === 'character') await page.getByRole('button', { name: `${name}`, exact: true }).click();
      else await page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) }).getByRole('heading').getByRole('button').click();
      const color = page.getByRole('button', { name: 'Speech color', exact: true });
      if (kind === 'persona') {
        await expect(color).toContainText('Default');
        await color.click();
        const picker = page.getByRole('dialog', { name: 'Choose color', exact: true });
        const hex = picker.getByRole('textbox', { name: 'Hex color', exact: true });
        await expect(hex).toHaveValue('#99bbdd');
        await hex.fill('#ffffff');
        await picker.getByRole('button', { name: 'Apply color', exact: true }).click();
      }
      await page.getByRole('button', { name: 'Clear color', exact: true }).press('Enter');
      await expect(color).toBeFocused();
      await expect(color).toContainText('Default');
      await expect(color.locator('.color-picker-swatch')).toHaveCSS('background-color',
        kind === 'character' ? 'rgb(238, 170, 136)' : 'rgb(153, 187, 221)');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    }
    await expect(observer.locator('.part.assistant .direct-speech')).toHaveCSS('color', 'rgb(238, 170, 136)');
    expect((await library()).characters.find(item => item.id === character.id)).not.toHaveProperty('speechColor');
    expect((await library()).personas.find(item => item.id === persona.id)).not.toHaveProperty('speechColor');
    expect(await state()).toEqual(before);
    await navigateWorkspace(page, 'Story');
    await page.reload();
    await expect(page.locator('.part.assistant .direct-speech')).toHaveCSS('color', 'rgb(238, 170, 136)');
    await expect(page.locator('.part.user .direct-speech')).toHaveCSS('color', 'rgb(153, 187, 221)');
    await expect(page.locator('.part.user .chat-markdown')).toHaveCSS('font-size', '18px');
    await expect(page.locator('.part.assistant .chat-markdown')).toHaveCSS('font-size', '18px');
    await page.screenshot({ path: testInfo.outputPath('default-speech-colors.png'), fullPage: true });
  } finally {
    await observer.close();
  }
});

for (const width of [1440, 390, 320]) test(`custom HSL picker previews, validates and cancels safely at ${width}px`, async ({ page, setAppearance }, testInfo) => {
  await page.setViewportSize({ width, height: width === 320 ? 640 : 900 });
  await page.goto('/');
  await setAppearance({ theme: 'dark', characterSpeechColor: '#c9a8f0', personaSpeechColor: null, chatTextScale: 100 });
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Personas');
  await page.getByRole('button', { name: 'New persona', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill(`HSL picker ${width}`);
  const trigger = page.getByRole('button', { name: 'Speech color', exact: true });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: 'Choose color', exact: true });
  const preview = picker.getByRole('region', { name: 'Chat text preview', exact: true });
  const personaSpeech = preview.locator('.part.user .direct-speech');
  const characterSpeech = preview.locator('.part.assistant .direct-speech');
  const hex = picker.getByRole('textbox', { name: 'Hex color', exact: true });
  const hue = picker.getByRole('slider', { name: 'Hue', exact: true });
  const saturation = picker.getByRole('slider', { name: 'Saturation', exact: true });
  const lightness = picker.getByRole('slider', { name: 'Lightness', exact: true });
  const apply = picker.getByRole('button', { name: 'Apply color', exact: true });
  await expect(picker.getByRole('heading', { level: 2 })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(picker.getByRole('heading', { level: 2 })).toBeFocused();
  for (const control of [hue, saturation, lightness, hex]) {
    await control.press('Tab');
    await expect(control).toBeFocused();
  }
  await expect(page.locator('input[type=color]')).toHaveCount(0);
  await expect(hex).toHaveValue('#a8c9f0');
  await expect(personaSpeech).toHaveCSS('color', 'rgb(168, 201, 240)');
  await expect(characterSpeech).toHaveCSS('color', 'rgb(201, 168, 240)');
  await picker.getByRole('group', { name: 'Pastels', exact: true }).getByRole('button', { name: 'Pastel mint', exact: true }).click();
  await expect(hex).toHaveValue('#b8dfc4');
  await expect(personaSpeech).toHaveCSS('color', 'rgb(184, 223, 196)');
  await expect(characterSpeech).toHaveCSS('color', 'rgb(201, 168, 240)');
  await expect(preview).toBeInViewport({ ratio: 1 });
  await expect(picker.getByRole('button', { name: 'Pastel mint', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(apply).toBeInViewport({ ratio: 1 });
  await picker.screenshot({ path: testInfo.outputPath('hsl-picker-pastels.png') });
  expect(await picker.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await hex.fill('#12oops');
  await expect(hex).toHaveAttribute('aria-invalid', 'true');
  await expect(apply).toBeDisabled();
  await expect(personaSpeech).toHaveCSS('color', 'rgb(184, 223, 196)');
  await expect(picker.getByRole('alert')).toHaveText('Use a six-digit hex color.');
  await picker.getByRole('button', { name: 'Cancel', exact: true }).focus();
  await picker.getByRole('button', { name: 'Cancel', exact: true }).press('Tab');
  await expect(picker.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await hex.press('Enter');
  await expect(picker).toBeVisible();
  await page.mouse.click(2, 2);
  await expect(picker).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(trigger).toContainText('Default');

  await trigger.press('Enter');
  await expect(picker.getByRole('heading', { level: 2 })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(picker.getByRole('heading', { level: 2 })).toBeFocused();
  await expect(hex).toHaveValue('#a8c9f0');
  await hex.fill('#ff0000');
  await hue.focus();
  await hue.press('Home');
  await hue.press('ArrowRight');
  await expect(hex).toHaveValue('#ff0400');
  await hue.fill('120');
  await expect(hex).toHaveValue('#00ff00');
  await expect(personaSpeech).toHaveCSS('color', 'rgb(0, 255, 0)');
  await expect(characterSpeech).toHaveCSS('color', 'rgb(201, 168, 240)');
  await saturation.fill('0');
  await expect(hex).toHaveValue('#808080');
  await hue.fill('240');
  await saturation.fill('100');
  await expect(hex).toHaveValue('#0000ff');
  await lightness.fill('0');
  await expect(hex).toHaveValue('#000000');
  await hue.fill('60');
  await lightness.fill('50');
  await expect(hex).toHaveValue('#ffff00');
  await lightness.fill('100');
  await expect(hex).toHaveValue('#ffffff');
  await lightness.fill('50');
  await expect(hex).toHaveValue('#ffff00');
  await apply.focus();
  await apply.press('Tab');
  await expect(apply).toBeFocused();
  await hue.press('Shift+Tab');
  await expect(hue).toBeFocused();
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(trigger).toContainText('Default');
  await trigger.click();
  await hex.fill('#f2b8c6');
  await page.mouse.click(1, 1);
  await expect(picker).toHaveCount(0);
  await expect(trigger).toContainText('Default');
  await trigger.click();
  if (width === 320) {
    await page.setViewportSize({ width, height: 599 });
    const lastPreset = picker.getByRole('button', { name: 'Charcoal', exact: true });
    await lastPreset.click();
    await expect(hex).toHaveValue('#3c4350');
    await expect(apply).toBeInViewport({ ratio: 1 });
    await picker.screenshot({ path: testInfo.outputPath('short-color-picker.png') });
  }
  await hex.fill('#ABCDEF');
  await hex.press('Enter');
  await expect(picker).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(trigger).toContainText('#ABCDEF');
  // Applying a color must not submit the containing editor.
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: `HSL picker ${width}`, exact: true })).toBeVisible();
  const library = await page.request.get('/api/library').then(response => response.json() as Promise<LibrarySnapshot>);
  expect(library.personas.find(persona => persona.name === `HSL picker ${width}`)?.speechColor).toBe('#abcdef');
});
