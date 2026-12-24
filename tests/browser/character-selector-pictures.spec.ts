import { navigateWorkspace } from './workspace-navigation';
import { selectLibraryCategory } from './library-card-helpers';
import { expect, type Locator } from '@playwright/test';
import { test } from './isolated-app';
import type { ChatSnapshot } from '../../src/shared/contracts';
import type { LibrarySnapshot } from '../../src/shared/library';
import { quadrantPicture } from '../support/pictures';
import { participantRow, openChatTool, openNewChatSettings, openChatCreation, addChatModel } from './chat-tools';

async function expectInlinePortrait(option: Locator, row = false) {
  const avatar = await option.locator('.character-avatar').boundingBox();
  const text = await option.locator(row ? 'strong' : '.select-option-text').boundingBox();
  const bounds = await option.boundingBox();
  if (!avatar || !text || !bounds) throw new Error('Missing inline portrait geometry');
  if (row) expect(avatar.width).toBeGreaterThanOrEqual(40);
  else expect(avatar.width).toBe(24);
  expect(avatar.height).toBe(avatar.width);
  expect(avatar.x + avatar.width).toBeLessThan(text.x);
  expect(text.x + text.width).toBeLessThanOrEqual(bounds.x + bounds.width);
  const aligned = row ? bounds : text;
  expect(Math.abs(avatar.y + avatar.height / 2 - aligned.y - aligned.height / 2)).toBeLessThanOrEqual(1);
}

test('character selectors show saved portraits and fallbacks while preserving selection at desktop and phone widths', async ({ page, browserApp }, testInfo) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  const library = (): Promise<LibrarySnapshot> => page.request.get('/api/library').then(response => response.json());
  const base64 = (await quadrantPicture()).toString('base64');
  const names = ['Selector portrait', 'Selector unavailable', 'Selector unpictured'];
  const comment = 'A very long local title that should wrap beside the portrait on a narrow screen';
  for (const [index, name] of names.entries()) {
    const response = await page.request.post('/api/library', {
      headers: { Origin: browserApp.url },
      data: {
        kind: 'characters', revision: (await library()).revision, requestId: crypto.randomUUID(),
        data: { name, titleComment: index === 2 ? comment : '', description: '', personality: '', scenario: '', first_mes: '', mes_example: '' },
        tagIds: [], expectedPicture: null,
        ...(index < 2 ? { picture: { mode: 'replace', base64, crop: { version: 1, x: 0.25, y: 0, width: 0.5, height: 1 } } } : {}),
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await addChatModel(page);
  const persona = await page.request.post('/api/library', {
    headers: { Origin: browserApp.url },
    data: { kind: 'personas', revision: (await library()).revision, data: { name: 'Selector visitor', description: '' } },
  });
  expect(persona.ok(), await persona.text()).toBe(true);
  const saved = await library();
  const portrait = saved.characters.find(character => character.name === names[0]);
  const unavailable = saved.characters.find(character => character.name === names[1]);
  const unpictured = saved.characters.find(character => character.name === names[2]);
  const picture = saved.characterPictures.find(picture => picture.characterId === portrait?.id);
  const brokenPicture = saved.characterPictures.find(picture => picture.characterId === unavailable?.id);
  if (!portrait || !unavailable || !unpictured || !picture || !brokenPicture) throw new Error('Missing selector fixtures');
  await page.route(`**${brokenPicture.thumbnailUrl}`, route => route.abort());
  const longLabel = `${unpictured.name} — ${comment}`;
  await page.reload();

  for (const width of [1280, 801, 800, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await navigateWorkspace(page, 'Libraries');
    await selectLibraryCategory(page, 'Chats');
    await openChatCreation(page);
    const selector = page.getByRole('button', { name: 'Character', exact: true });
    await expect(selector).toHaveAccessibleDescription('None selected');
    await expect(selector.locator('.character-avatar')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Persona', exact: true }).locator('.character-avatar')).toHaveCount(0);
    await selector.click();
    const picker = page.getByRole('dialog', { name: 'Select character', exact: true });
    const portraitOption = participantRow(picker, portrait.name);
    const missingOption = participantRow(picker, longLabel);
    const clear = picker.getByRole('button', { name: 'Clear selection', exact: true });
    await expect(clear).toBeDisabled();
    const close = picker.getByRole('button', { name: 'Close', exact: true });
    await expect(close).toBeInViewport({ ratio: 1 });
    await expect(clear).toBeInViewport({ ratio: 1 });
    const [first, last] = await Promise.all([close.boundingBox(), clear.boundingBox()]);
    expect(first && last && (first.x + first.width <= last.x || first.y + first.height <= last.y)).toBe(true);
    await portraitOption.scrollIntoViewIfNeeded();
    await expect(portraitOption.locator('img')).toHaveAttribute('src', picture.thumbnailUrl);
    await expect.poll(() => portraitOption.locator('img').evaluate(image => image instanceof HTMLImageElement && image.naturalWidth > 0)).toBe(true);
    const unavailableOption = participantRow(picker, unavailable.name);
    await unavailableOption.scrollIntoViewIfNeeded();
    await expect(unavailableOption.locator('.picture-placeholder')).toContainText('Picture unavailable');
    await missingOption.scrollIntoViewIfNeeded();
    await expect(missingOption.locator('.picture-placeholder')).toContainText('No picture');
    await expectInlinePortrait(portraitOption, true);
    await expectInlinePortrait(missingOption, true);
    await expect(picker).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath(`new-chat-options-${width}.png`), fullPage: true });
    await portraitOption.press('Enter');
    const preview = page.getByRole('region', { name: 'Character', exact: true }).getByRole('article');
    await expect(selector).toHaveAccessibleDescription(portrait.name);
    await expect(preview.getByRole('heading')).toHaveText(portrait.name);
    await expect(preview.locator('img')).toHaveAttribute('src', picture.thumbnailUrl);
    await selector.press('ArrowDown');
    await expect(portraitOption).toHaveAttribute('aria-current', 'true');
    await clear.press('Enter');
    await expect(selector).toHaveAccessibleDescription('None selected');
    await expect(selector.locator('.character-avatar')).toHaveCount(0);
    await selector.click();
    await portraitOption.locator('img').click();
    await expect(preview.locator('img')).toHaveAttribute('src', picture.thumbnailUrl);
    await expect(preview.locator('img')).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath(`new-chat-selection-${width}.png`), fullPage: true });
    await page.getByRole('button', { name: 'Start chat', exact: true }).click();
    await openNewChatSettings(page);

    await expect(page.getByLabel('Chat title')).toBeVisible();
    const chatId = await page.evaluate(() => localStorage.getItem('roleplay-chat'));
    const state = (): Promise<ChatSnapshot> => page.request.get(`/api/chats/${chatId}`).then(response => response.json());
    expect((await state()).settings.characterId).toBe(portrait.id);
    await expect(selector.locator('img')).toHaveAttribute('src', picture.thumbnailUrl);
    await expectInlinePortrait(selector);
    await selector.click();
    await unavailableOption.click();
    await expect(selector.locator('.picture-placeholder')).toContainText('Picture unavailable');
    await selector.click();
    await missingOption.click();
    await expect(selector.locator('.select-option-text')).toHaveText(longLabel);
    await expectInlinePortrait(selector);
    await selector.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`chat-settings-selection-${width}.png`), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // Changes remain drafts until Save, then survive reopening the settings.
    expect((await state()).settings.characterId).toBe(portrait.id);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByLabel('Your next turn')).toBeVisible();
    expect((await state()).settings.characterId).toBe(unpictured.id);
    await openChatTool(page, 'Chat settings');
    await expect(selector.locator('.select-option-text')).toHaveText(longLabel);
    await expect(selector.locator('.picture-placeholder')).toContainText('No picture');
    await selector.press('ArrowDown');
    await expect(missingOption).toHaveAttribute('aria-current', 'true');
    await picker.getByRole('button', { name: 'No character', exact: true }).press('Enter');
    await expect(selector.locator('.character-avatar')).toHaveCount(0);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('dialog', { name: 'Leave editor?', exact: true }).getByRole('button', { name: 'Leave editor', exact: true }).click();
    expect((await state()).settings.characterId).toBe(unpictured.id);
  }
});
