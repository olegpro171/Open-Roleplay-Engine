import { navigateWorkspace } from './workspace-navigation';
import { confirmLeaveEditor, libraryImportInput, openLibraryActions, selectLibraryCategory } from './library-card-helpers';
import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { cardPng, padCardPng, pngChunk, quadrantPicture, pixel } from '../support/pictures';
import type { LibrarySnapshot } from '../../src/shared/library';
import { russianPack } from '../../src/shared/localization';

const fields = (name: string) => ({ name, description: 'A quiet keeper of the old observatory. '.repeat(30), personality: '', scenario: '', first_mes: '', mes_example: '', lorebookId: null });
const row = (page: Page, name: string) => page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
async function library(page: Page): Promise<LibrarySnapshot> { return page.request.get('/api/library').then(response => response.json()); }
async function command(page: Page, url: string, data: unknown, method = 'POST') {
  const response = await page.request.fetch(`/api${url}`, { method, data, headers: { Origin: new URL(page.url()).origin } });
  expect(response.ok(), await response.text()).toBe(true); return response.json();
}
async function login(page: Page) {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/'); await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await navigateWorkspace(page, 'Libraries'); await selectLibraryCategory(page, 'Characters');
}
async function corner(page: Page) {
  await page.getByRole('button', { name: 'Adjust crop', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Adjust picture crop' });
  await expect(dialog.getByRole('heading', { level: 2 })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('heading', { level: 2 })).toBeFocused();
  // Native range controls make the complete crop accessible from the keyboard.
  await dialog.getByLabel('Zoom', { exact: true }).press('End');
  await dialog.getByLabel('Horizontal position', { exact: true }).focus(); await page.keyboard.press('Home');
  await dialog.getByLabel('Vertical position', { exact: true }).focus(); await page.keyboard.press('Home');
  return dialog;
}
async function upload(page: Page, bytes: Buffer, label = 'Choose picture') {
  await page.getByLabel(label, { exact: true }).setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: bytes });
  await expect(page.getByRole('button', { name: 'Adjust crop', exact: true })).toBeEnabled();
}

test('imports a PNG card with a null lorebook and retains its picture and greetings', async ({ page }) => {
  await login(page);
  const source = { spec: 'chara_card_v2', data: { ...fields('Null book browser keeper'), first_mes: 'The keeper welcomes you.', alternate_greetings: ['The keeper waves.'], character_book: null } };
  const before = await library(page);
  await libraryImportInput(page, 'Import character').setInputFiles({ name: 'null-book.png', mimeType: 'image/png', buffer: cardPng(await quadrantPicture(), source) });
  await expect(page.getByRole('heading', { name: `Review ${source.data.name}` })).toBeVisible();
  await expect(page.locator('.import-picture .cropped-picture')).toBeVisible();
  const review = page.locator('.character-import-review');
  await expect(review.getByRole('radio')).toHaveCount(3);
  await expect(review.getByText('Tag list', { exact: true })).toHaveCount(0);
  await expect(review.getByRole('status')).toHaveText('No tags will be added.');
  expect((await library(page)).characters).toEqual(before.characters);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(row(page, source.data.name)).toBeVisible();
  const saved = await library(page), card = saved.characters.find(card => card.name === source.data.name);
  if (!card) throw new Error('Missing null-book character');
  expect(card.lorebookId).toBeNull();
  expect(saved.lorebooks).toEqual(before.lorebooks);
  const picture = saved.characterPictures.find(item => item.characterId === card.id);
  if (!picture) throw new Error('Missing null-book character picture');
  await expect(row(page, card.name).locator('img')).toHaveAttribute('src', picture.thumbnailUrl);
  await row(page, source.data.name).getByRole('button', { name: `${source.data.name}`, exact: true }).click();
  await page.getByRole('tab', { name: 'Greetings', exact: true }).click();
  await expect(page.getByLabel('Greeting', { exact: true })).toHaveValue(source.data.first_mes);
  await expect(page.getByLabel('Alternate greeting 1', { exact: true })).toHaveValue(source.data.alternate_greetings[0]);
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Extract embedded lorebook', exact: true })).toHaveCount(0);
});

test('reviews and commits cards above both previous limits on desktop and phone', async ({ page }, testInfo) => {
  await login(page);
  const pngName = 'Large PNG browser keeper';
  const png = padCardPng(cardPng(await quadrantPicture(), fields(pngName)), 12_000_000);
  const jsonName = 'Large JSON browser keeper';
  const json = Buffer.from(JSON.stringify({ ...fields(jsonName), extensions: { retained: 'x'.repeat(2_100_000) } }));
  const picker = libraryImportInput(page, 'Import character');
  const review = page.locator('.character-import-review');
  for (const [width, name, buffer, extension] of [[1280, pngName, png, 'png'], [390, jsonName, json, 'json']] as const) {
    await page.setViewportSize({ width, height: 844 });
    const before = (await library(page)).revision;
    await picker.setInputFiles({ name: `large.${extension}`, mimeType: extension === 'png' ? 'image/png' : 'application/json', buffer });
    await expect(review.getByRole('heading', { name: `Review ${name}` })).toBeVisible();
    await expect(review.locator('.cropped-picture')).toHaveCount(extension === 'png' ? 1 : 0);
    expect((await library(page)).revision).toBe(before);
    for (const theme of ['dark', 'light', 'midnight-black']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await expect(review.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
      expect(await review.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await review.screenshot({ path: testInfo.outputPath(`card-review-${theme}-${width}.png`) });
    }
    await review.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(row(page, name)).toBeVisible();
    const saved = await library(page);
    const character = saved.characters.find(item => item.name === name);
    expect(character?.source?.name).toBe(name);
    expect(saved.characterPictures.some(picture => picture.characterId === character?.id)).toBe(extension === 'png');
  }
});

test('recrops a saved PNG card above the standalone picture limit', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  const name = 'Large saved recrop';
  const png = padCardPng(cardPng(await quadrantPicture(), fields(name)), 12_000_000);
  await libraryImportInput(page, 'Import character').setInputFiles({ name: 'large.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByRole('heading', { name: `Review ${name}` })).toBeVisible();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(row(page, name)).toBeVisible();
  const saved = await library(page);
  const card = saved.characters.find(item => item.name === name);
  const picture = saved.characterPictures.find(item => item.characterId === card?.id);
  if (!card || !picture) throw new Error('Missing imported character or picture');
  await row(page, name).getByRole('button', { name, exact: true }).click();
  const dialog = await corner(page);
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  const crop = { version: 1, x: 0, y: 0, width: .125, height: .25 };
  const responsePromise = page.waitForResponse(response => new URL(response.url()).pathname === `/api/library/${card.id}` && response.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const response = await responsePromise;
  expect(response.status(), await response.text()).toBe(200);
  expect(response.request().postDataJSON().picture).toEqual({ mode: 'keep', key: picture.key, crop });
  await expect(row(page, name)).toBeVisible();
  const recropped = (await library(page)).characterPictures.find(item => item.characterId === card.id);
  if (!recropped) throw new Error('Missing recropped picture');
  expect(recropped.crop).toEqual(crop);
  expect(recropped.key).not.toBe(picture.key);
  const original = await page.request.get(recropped.originalUrl);
  expect(original.ok()).toBe(true);
  const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  expect(digest(await original.body())).toBe(digest(png));
});

test('keeps the current Character section active when a saved crop preview finishes', async ({ page }) => {
  await login(page);
  const data = fields('Keeper with a portrait');
  const base64 = (await quadrantPicture()).toString('base64');
  const image = await command(page, '/pictures/preview', { base64 });
  const { id } = await command(page, '/library', {
    kind: 'characters', data, revision: (await library(page)).revision, requestId: crypto.randomUUID(),
    expectedPicture: null, picture: { mode: 'replace', base64, crop: image.crop },
  });
  const picture = (await library(page)).characterPictures.find(item => item.characterId === id);
  if (!picture) throw new Error('Missing saved portrait');
  await row(page, data.name).getByRole('button', { name: data.name, exact: true }).click();
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route(picture.originalUrl, async route => { await delayed; await route.continue(); });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  const adjust = page.getByRole('button', { name: 'Adjust crop', exact: true });
  try {
    await adjust.click();
    await expect(save).toBeDisabled();
    await page.getByRole('tab', { name: 'Greetings', exact: true }).click();
  } finally { release(); }
  await expect(save).toBeEnabled();
  await expect(page.locator('dialog:modal')).toHaveCount(0);
  await page.getByLabel('Greeting', { exact: true }).fill('Welcome to the pass.');
  await page.getByRole('tab', { name: 'Profile', exact: true }).click();
  await adjust.click();
  await expect(page.getByRole('dialog', { name: 'Adjust picture crop' })).toBeVisible();
});

test('keeps a cached crop draft available after another editor replaces its picture', async ({ page }) => {
  await login(page);
  const data = fields('Concurrent crop draft');
  const original = await quadrantPicture();
  const originalBase64 = original.toString('base64');
  const initial = await command(page, '/pictures/preview', { base64: originalBase64 });
  const { id } = await command(page, '/library', {
    kind: 'characters', data, revision: (await library(page)).revision, requestId: crypto.randomUUID(),
    expectedPicture: null, picture: { mode: 'replace', base64: originalBase64, crop: initial.crop },
  });
  const character = row(page, data.name);
  await character.getByRole('button', { name: data.name, exact: true }).click();
  const dialog = await corner(page);
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  const before = await library(page);
  const picture = before.characterPictures.find(item => item.characterId === id);
  if (!picture) throw new Error('Missing initial picture');
  const newerBase64 = (await sharp({ create: { width: 160, height: 160, channels: 3, background: 'teal' } }).png().toBuffer()).toString('base64');
  const newer = await command(page, '/pictures/preview', { base64: newerBase64 });
  await command(page, `/library/${id}`, {
    kind: 'characters', data: { ...data, description: 'Newer text' }, revision: before.revision, requestId: crypto.randomUUID(),
    expectedPicture: picture.key, picture: { mode: 'replace', base64: newerBase64, crop: newer.crop },
  }, 'PUT');
  const reconcile = page.getByRole('button', { name: 'Use current text and tags; keep my picture draft', exact: true });
  await expect(reconcile).toBeVisible();
  await page.getByRole('dialog', { name: 'Warning' }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Review embedded tags', exact: true })).toBeDisabled();
  await page.getByRole('tab', { name: 'Profile', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Adjust crop', exact: true })).toBeEnabled();
  await page.getByLabel('Character description').fill('Local text while the editor is stale.');
  await page.getByRole('button', { name: 'Current saved text and tags', exact: true }).click();
  await reconcile.click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(character).toContainText('Newer text');
  const recovered = (await library(page)).characterPictures.find(item => item.characterId === id);
  if (!recovered) throw new Error('Missing recovered picture');
  expect(recovered.crop).toEqual({ version: 1, x: 0, y: 0, width: .125, height: .25 });
  expect(await page.request.get(recovered.originalUrl).then(response => response.body())).toEqual(original);
});

test('keeps Russian picture and color controls grouped as the editor narrows', async ({ page }, testInfo) => {
  await login(page);
  const name = 'Russian picture layout';
  await page.getByRole('button', { name: 'New character', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await upload(page, await sharp(await quadrantPicture()).resize(640, 640).png().toBuffer());
  await page.getByRole('button', { name: 'Speech color', exact: true }).click();
  await page.getByRole('dialog', { name: 'Choose color', exact: true })
    .getByRole('button', { name: 'Apply color', exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(row(page, name)).toBeVisible();
  // Layout qualification uses the built-in catalog even after custom-pack workflows.
  await page.route('**/api/localization/ru', route => route.fulfill({ json: russianPack }));
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  await navigateWorkspace(page, 'Библиотека');
  await page.getByRole('button', { name: 'Персонажи', exact: true }).click();
  await row(page, name).getByRole('button', { name, exact: true }).click();
  const color = page.getByRole('button', { name: 'Цвет прямой речи', exact: true });
  const picture = page.getByRole('region', { name: 'Изображение персонажа', exact: true });
  for (const width of [1280, 801, 800, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    await color.scrollIntoViewIfNeeded();
    expect(await color.evaluate(button => {
      const bounds = button.getBoundingClientRect();
      return [...button.children].every(child => {
        const rect = child.getBoundingClientRect();
        return rect.left >= bounds.left && rect.right <= bounds.right && child.scrollWidth <= child.clientWidth;
      });
    })).toBe(true);
    const before = await color.boundingBox();
    await page.getByRole('button', { name: 'Сбросить цвет', exact: true }).click();
    await expect(color).toHaveText('По умолчанию');
    const label = color.getByText('По умолчанию', { exact: true });
    expect(await label.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return new Set(Array.from(range.getClientRects(), part => part.top)).size;
    })).toBe(1);
    expect(await label.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    if (width === 320) await color.screenshot({ path: testInfo.outputPath('russian-default-color-320.png') });
    const after = await color.boundingBox();
    if (!before || !after) throw new Error('Missing speech color selector');
    expect(after.x).toBe(before.x);
    expect(after.width).toBeGreaterThan(before.width);
    await color.click();
    await page.getByRole('dialog', { name: 'Выбор цвета', exact: true })
      .getByRole('button', { name: 'Применить цвет', exact: true }).click();
    await picture.scrollIntoViewIfNeeded();
    const crop = await picture.getByRole('button', { name: 'Обрезать', exact: true }).boundingBox();
    const upload = await picture.getByRole('button', { name: 'Заменить', exact: true }).boundingBox();
    const remove = await picture.getByRole('button', { name: 'Удалить изображение', exact: true }).boundingBox();
    if (!crop || !upload || !remove) throw new Error('Missing picture actions');
    expect(crop.width).toBe(144);
    if (width <= 390) expect(upload.y).toBeGreaterThan(crop.y + crop.height);
    else expect(upload.x).toBeGreaterThan(crop.x + crop.width);
    expect(remove.x).toBeGreaterThanOrEqual(upload.x + upload.width);
    expect(remove.y).toBe(upload.y);
    const colorBounds = await color.boundingBox();
    const pictureBounds = await picture.boundingBox();
    if (!colorBounds || !pictureBounds) throw new Error('Missing appearance fields');
    if (width === 1280) expect(colorBounds.x).toBeGreaterThan(pictureBounds.x + pictureBounds.width);
    if (width <= 390) expect(colorBounds.y).toBeGreaterThan(pictureBounds.y + pictureBounds.height);
    expect(await picture.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`russian-picture-editor-${width}.png`) });
  }
  await picture.getByRole('button', { name: 'Обрезать', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('heading', { level: 2 })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(picture.getByRole('button', { name: 'Обрезать', exact: true })).not.toBeFocused();
});

test('keeps crop/editor save levels separate, recovers exact saves, and refreshes another tab', async ({ page, context }) => {
  await login(page); const image = await quadrantPicture();
  await page.getByRole('button', { name: 'New character', exact: true }).click(); await page.getByLabel('Name', { exact: true }).fill('Picture browser keeper');
  await upload(page, image); const dialog = await corner(page);
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Adjust crop', exact: true })).toBeFocused();
  expect((await library(page)).characters.some(card => card.name === 'Picture browser keeper')).toBe(false);
  await page.getByRole('button', { name: 'Save', exact: true }).click(); await expect(row(page, 'Picture browser keeper')).toBeVisible();
  const saved = await library(page), card = saved.characters.find(card => card.name === 'Picture browser keeper'); if (!card) throw new Error('Missing saved character');
  const picture = saved.characterPictures.find(item => item.characterId === card.id); if (!picture) throw new Error('Missing saved picture');
  expect(picture.crop).toEqual({ version: 1, x: 0, y: 0, width: .125, height: .25 });
  expect(await pixel(await page.request.get(picture.thumbnailUrl).then(response => response.body()), 160, 160)).toEqual([240,30,30,255]);
  const other = await context.newPage(); await other.goto('/'); await navigateWorkspace(other, 'Libraries'); await selectLibraryCategory(other, 'Characters');
  await expect(row(other, card.name).locator('img')).toHaveAttribute('src', picture.thumbnailUrl);
  await row(page, card.name).getByRole('button', { name: `${card.name}`, exact: true }).click();
  await upload(page, await sharp({ create: { width: 100, height: 300, channels: 4, background: 'teal' } }).png().toBuffer(), 'Replace picture');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await confirmLeaveEditor(page);
  expect((await library(page)).characterPictures.find(item => item.characterId === card.id)?.key).toBe(picture.key);
  await row(page, card.name).getByRole('button', { name: `${card.name}`, exact: true }).click();
  const cancelled = await corner(page);
  await cancelled.getByRole('button', { name: 'Reset', exact: true }).click();
  await page.mouse.click(2, 2);
  await expect(cancelled).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Adjust crop', exact: true })).toBeFocused();
  const before = await library(page); await page.getByRole('button', { name: 'Save', exact: true }).click(); await expect(row(page, card.name)).toBeVisible(); expect((await library(page)).revision).toBe(before.revision);
  await row(page, card.name).getByRole('button', { name: `${card.name}`, exact: true }).click(); await upload(page, image, 'Replace picture');
  await page.getByLabel('Character description').fill('Text and picture survive uncertain acknowledgement.');
  const sent: unknown[] = [];
  await page.route(`**/api/library/${card.id}`, async route => { sent.push(route.request().postDataJSON()); await route.fetch(); await route.abort(); });
  await page.getByRole('button', { name: 'Save', exact: true }).click(); await expect(page.getByRole('button', { name: 'Retry same save', exact: true })).toBeEnabled();
  await expect(page.getByLabel('Character description')).toHaveValue('Text and picture survive uncertain acknowledgement.'); await expect(page.getByLabel('Character description')).toBeDisabled();
  await page.unroute(`**/api/library/${card.id}`); await page.route(`**/api/library/${card.id}`, async route => { sent.push(route.request().postDataJSON()); await route.continue(); });
  await page.getByRole('button', { name: 'Retry same save', exact: true }).click(); await expect(row(page, card.name)).toBeVisible(); expect(sent[1]).toEqual(sent[0]);
  const replacement = (await library(page)).characterPictures.find(item => item.characterId === card.id); if (!replacement) throw new Error('Missing replacement'); expect(replacement.key).not.toBe(picture.key);
  await expect(row(other, card.name).locator('img')).toHaveAttribute('src', replacement.thumbnailUrl);
  await (await openLibraryActions(page, row(page, card.name))).getByRole('menuitem', { name: /^Duplicate(?: |$)/ }).click(); await expect(row(page, `${card.name} copy`)).toBeVisible();
  await row(page, `${card.name} copy`).getByRole('heading').getByRole('button').click(); await page.getByRole('button', { name: 'Remove picture', exact: true }).click(); await page.getByRole('button', { name: 'Save', exact: true }).click(); await expect(row(page, `${card.name} copy`)).toContainText('No picture');
  expect((await library(page)).characterPictures.find(item => item.characterId === card.id)?.key).toBe(replacement.key); await other.close();
});

test('reviews PNG artwork, preserves diagnostics, blocks failed art and retains picture drafts through conflicts/tag edits', async ({ page }) => {
  await login(page);
  const source = { spec: 'chara_card_v3', data: { ...fields('Picture imported card'), tags: ['picture-imported-tag'], character_book: { name: 'Picture import book', entries: [], extensions: {} } } };
  const image = await quadrantPicture(); const original = cardPng(image, source);
  await libraryImportInput(page, 'Import character').setInputFiles({ name: 'card.png', mimeType: 'image/png', buffer: original });
  await expect(page.getByRole('heading', { name: 'Review Picture imported card' })).toBeVisible(); await expect(page.locator('.import-picture .cropped-picture')).toBeVisible();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(row(page, source.data.name)).toBeVisible(); await row(page, source.data.name).getByRole('button', { name: `${source.data.name}`, exact: true }).click();
  await upload(page, image, 'Replace picture'); await page.getByLabel('Character description').fill('Local text remains after definite failure');
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await page.getByRole('button', { name: 'Manage tags', exact: true }).click(); const manager = page.getByRole('dialog', { name: 'Manage tags', exact: true });
  await manager.getByRole('button', { name: 'New tag', exact: true }).click();
  await manager.getByLabel('New tag name').fill('picture-manager-tag'); await manager.getByRole('button', { name: 'Create tag', exact: true }).click(); await expect(manager.getByRole('checkbox', { name: 'picture-manager-tag', exact: true })).toBeVisible(); await manager.getByRole('button', { name: 'Close tag manager', exact: true }).click();
  await page.getByRole('tab', { name: 'Profile', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Adjust crop', exact: true })).toBeEnabled();
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await page.getByRole('button', { name: 'Review embedded tags', exact: true }).click(); await page.getByRole('radio', { name: 'All tags', exact: true }).check(); await page.getByRole('button', { name: 'Apply reviewed tags', exact: true }).click();
  await page.getByRole('tab', { name: 'Profile', exact: true }).click();
  const saved = await library(page), card = saved.characters.find(card => card.name === source.data.name); if (!card) throw new Error('Missing imported character');
  await page.route(`**/api/library/${card.id}`, route => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ message: 'Synthetic picture conflict' }) }));
  await page.getByRole('button', { name: 'Save', exact: true }).click(); await expect(page.getByRole('alert').filter({ hasText: 'Synthetic picture conflict' }).first()).toBeVisible();
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByLabel('Character description')).toHaveValue('Local text remains after definite failure'); await page.unroute(`**/api/library/${card.id}`);
  await command(page, `/library/${card.id}`, { kind: 'characters', revision: (await library(page)).revision, data: { ...fields(card.name), description: 'Newer independent text' } }, 'PUT');
  await expect(page.getByRole('button', { name: 'Use current text and tags; keep my picture draft', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Use current text and tags; keep my picture draft', exact: true }).click(); await expect(page.getByLabel('Character description')).toHaveValue('Newer independent text');
  await expect(page.getByRole('button', { name: 'Adjust crop', exact: true })).toBeEnabled(); await page.getByRole('button', { name: 'Save', exact: true }).click(); await expect(row(page, card.name)).toContainText('Newer independent text');
  const invalidSource = { ...source, data: { ...source.data, name: 'Picture metadata only' } }, invalid = Buffer.concat([image.subarray(0,8), pngChunk('tEXt', Buffer.from(`chara\0${Buffer.from(JSON.stringify(invalidSource)).toString('base64')}`))]);
  await libraryImportInput(page, 'Import character').setInputFiles({ name: 'invalid-card.png', mimeType: 'image/png', buffer: invalid }); await expect(page.getByRole('heading', { name: 'Review Picture metadata only' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
  await expect(page.getByRole('alert').filter({ hasText: 'Cancel and select a card with valid artwork' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Import without picture', exact: true })).toHaveCount(0);
  const beforeCancel = await library(page);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await library(page)).revision).toBe(beforeCancel.revision);
  expect((await library(page)).characters.some(card => card.name === invalidSource.data.name)).toBe(false);
});

test('keeps mixed library rows bounded and crop controls usable at desktop, phone, landscape and enlarged sizes', async ({ page }) => {
  await login(page); const image = await quadrantPicture(), tagIds: string[] = [];
  for (let index = 0; index < 8; index++) tagIds.push((await command(page, '/library/tags', { revision: (await library(page)).revision, name: `picture-visual-tag-${index}` })).id);
  const images = [image, await sharp({ create: { width: 100, height: 400, channels: 4, background: 'teal' } }).png().toBuffer(), await sharp({ create: { width: 600, height: 100, channels: 4, background: { r: 228, g: 170, b: 127, alpha: .5 } } }).png().toBuffer(), null];
  for (const [index, bytes] of images.entries()) {
    const data = fields(`Picture visual ${index} ${index === 1 ? 'with a long name that wraps predictably over two lines' : ''}`);
    const analysis = bytes ? await command(page, '/pictures/preview', { base64: bytes.toString('base64') }) : undefined;
    await command(page, '/library', { kind: 'characters', revision: (await library(page)).revision, requestId: crypto.randomUUID(), data, tagIds: index === 3 ? [] : tagIds, expectedPicture: null, ...(bytes ? { picture: { mode: 'replace', base64: bytes.toString('base64'), crop: analysis.crop } } : {}) });
  }
  const unavailable = (await library(page)).characters.find(card => card.name === 'Picture visual 2');
  if (!unavailable) throw new Error('Missing synthetic character for unavailable picture');
  // Resolve the fixture before intercepting images: thumbnail callbacks must
  // not start API requests that can outlive this page during test teardown.
  await page.route('**/picture/*/thumbnail', route => {
    const url = new URL(route.request().url());
    return url.pathname.includes(`/characters/${unavailable.id}/`) ? route.abort() : route.continue();
  });
  await page.reload(); await navigateWorkspace(page, 'Libraries'); await selectLibraryCategory(page, 'Characters');
  await row(page, 'Picture visual 2').scrollIntoViewIfNeeded(); await expect(row(page, 'Picture visual 2')).toContainText('Picture unavailable');
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    const rows = page.getByRole('article').filter({ has: page.getByRole('heading', { name: /^Picture visual / }) }); await expect(rows).toHaveCount(4);
    for (const characterRow of await rows.all()) {
      const heading = await characterRow.getByRole('heading').boundingBox();
      const description = await characterRow.locator('.library-card-description').boundingBox();
      if (!heading || !description) throw new Error('Missing character preview');
      const picture = await characterRow.locator('.picture-square').boundingBox();
      if (!picture) throw new Error('Missing character picture');
      const bounds = await characterRow.locator('.library-card-body').boundingBox();
      if (!bounds) throw new Error('Missing character row');
      expect(picture.height).toBeCloseTo(picture.width);
      expect(picture.y).toBeCloseTo(heading.y);
      expect(description.x).toBeGreaterThanOrEqual(picture.x + picture.width);
      expect(description.y + description.height).toBeLessThanOrEqual(bounds.y + bounds.height);
      if (width > 800) {
        expect(Math.abs(description.y + description.height - (picture.y + picture.height))).toBeLessThanOrEqual(1);
        const topMargin = picture.y - bounds.y;
        const bottomMargin = bounds.y + bounds.height - (picture.y + picture.height);
        expect(Math.abs(topMargin - bottomMargin)).toBeLessThanOrEqual(1);
      }
      const gap = description.y - (heading.y + heading.height);
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThanOrEqual(8);
      await expect(characterRow).not.toContainText('picture-visual-tag-');
    }
    const heights = await rows.evaluateAll(elements => elements.map(element => Math.round(element.getBoundingClientRect().height))); expect(new Set(heights).size).toBe(1);
    // Card height now contains the picture and equal padding, without a footer.
    expect(Math.max(...heights)).toBeLessThanOrEqual(width > 800 ? 150 : 130);
    const more = await rows.first().getByRole('button', { name: /^Actions for / }).boundingBox();
    if (!more) throw new Error('Missing character action trigger');
    expect(more.width).toBeGreaterThanOrEqual(44);
    expect(more.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await rows.first().scrollIntoViewIfNeeded(); await page.screenshot({ path: `test-results/pictures-library-${width}.png`, fullPage: true });
  }
  await row(page, 'Picture visual 0').getByRole('heading').getByRole('button').click();
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 568 }, { width: 740, height: 360 }, { width: 568, height: 320 }]) {
    await page.setViewportSize(viewport); await page.getByRole('button', { name: 'Adjust crop', exact: true }).click(); const dialog = page.getByRole('dialog', { name: 'Adjust picture crop' });
    const apply = dialog.getByRole('button', { name: 'Apply', exact: true });
    const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
    await expect(apply).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(dialog.locator('.crop-surface')).toBeInViewport({ ratio: 1 });
    const footer = (await dialog.locator('.crop-footer').boundingBox())!;
    const area = (await dialog.locator('.crop-surface').boundingBox())!;
    const title = (await dialog.getByRole('heading').boundingBox())!;
    expect(title.y + title.height).toBeLessThanOrEqual(area.y);
    expect(area.y + area.height).toBeLessThanOrEqual(footer.y);
    expect(Math.abs(area.height - area.width)).toBeLessThan(1);
    expect((await cancel.boundingBox())!.x).toBeLessThan((await apply.boundingBox())!.x);
    for (const slider of await dialog.getByRole('slider').all()) {
      await slider.scrollIntoViewIfNeeded();
      await expect(slider).toBeInViewport({ ratio: 1 });
      const bounds = (await slider.boundingBox())!;
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(footer.y);
    }
    await dialog.getByLabel('Zoom', { exact: true }).press('End'); const surface = dialog.locator('.crop-surface'); const box = await surface.boundingBox(); if (!box) throw new Error('Missing crop viewport');
    // Real pointer drag uses mouse capture for this deterministic browser fixture.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + box.width, box.y + box.height); await page.mouse.up();
    await page.screenshot({ path: `test-results/pictures-crop-${viewport.width}.png`, fullPage: true }); await page.keyboard.press('Escape');
  }
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' }); await page.getByRole('button', { name: 'Adjust crop', exact: true }).click(); await expect(page.getByRole('dialog').getByRole('button', { name: 'Apply', exact: true })).toBeVisible(); await page.keyboard.press('Escape');
  await page.emulateMedia({ forcedColors: 'none' }); await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  // 1280×900 at 200% zoom has a 640×450 CSS viewport and doubled pixel ratio.
  await page.setViewportSize({ width: 640, height: 450 });
  const zoomSession = await page.context().newCDPSession(page);
  await zoomSession.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 450, deviceScaleFactor: 2, mobile: false, screenWidth: 1280, screenHeight: 900 });
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(640);
  expect(await page.evaluate(() => document.documentElement.clientWidth)).toBe(640);
  expect(await page.locator('.document-panel').evaluate(element => element.scrollWidth <= element.clientWidth && element.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await row(page, 'Picture visual 0').scrollIntoViewIfNeeded(); await page.screenshot({ path: 'test-results/pictures-zoom200.png', fullPage: true });
  await zoomSession.send('Emulation.clearDeviceMetricsOverride'); await zoomSession.detach();
  await page.unrouteAll({ behavior: 'wait' });
});

test('ignores a closed editor’s delayed picture analysis and preserves the next editor draft', async ({ page }) => {
  await login(page);
  const image = await quadrantPicture();
  const preview = await command(page, '/pictures/preview', { base64: image.toString('base64') });
  let finish: (() => Promise<void>) | undefined;
  await page.route('**/api/pictures/preview', async route => {
    await new Promise<void>(resolve => {
      finish = async () => { try { await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(preview) }); } finally { resolve(); } };
    });
  });
  await page.getByRole('button', { name: 'New character', exact: true }).click(); await page.getByLabel('Name', { exact: true }).fill('Picture old delayed draft');
  await page.getByLabel('Choose picture', { exact: true }).setInputFiles({ name: 'first.png', mimeType: 'image/png', buffer: image });
  await expect(page.getByText('Validating and preparing picture…', { exact: true })).toBeVisible();
  await expect.poll(() => Boolean(finish)).toBe(true);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await confirmLeaveEditor(page);
  await page.getByRole('button', { name: 'New character', exact: true }).click(); await page.getByLabel('Name', { exact: true }).fill('Picture new delayed draft');
  if (!finish) throw new Error('Missing delayed analysis'); await finish(); await page.unroute('**/api/pictures/preview');
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Picture new delayed draft'); await expect(page.getByRole('button', { name: 'Adjust crop', exact: true })).toHaveCount(0);
  await upload(page, image); await page.getByRole('button', { name: 'Save', exact: true }).click(); await expect(row(page, 'Picture new delayed draft')).toBeVisible();
  expect((await library(page)).characters.some(card => card.name === 'Picture old delayed draft')).toBe(false);
});

test('clamps a phone touch drag and keeps the crop footer reachable', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  try {
    await login(page); const image = await quadrantPicture();
    await page.getByRole('button', { name: 'New character', exact: true }).click(); await page.getByLabel('Name', { exact: true }).fill('Picture touch draft'); await upload(page, image);
    const dialog = await corner(page), horizontal = dialog.getByLabel('Horizontal position', { exact: true }), vertical = dialog.getByLabel('Vertical position', { exact: true });
    for (let step = 0; step < 10; step++) { await horizontal.press('ArrowRight'); await vertical.press('ArrowRight'); }
    const box = await dialog.locator('.crop-surface').boundingBox(); if (!box) throw new Error('Missing touch crop surface');
    const session = await context.newCDPSession(page);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 12, y: box.y + 12 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: box.x + box.width - 12, y: box.y + box.height - 12 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(horizontal).toHaveValue('0'); await expect(vertical).toHaveValue('0');
    await expect(dialog.getByRole('button', { name: 'Apply', exact: true })).toBeInViewport();
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await confirmLeaveEditor(page);
    expect((await library(page)).characters.some(card => card.name === 'Picture touch draft')).toBe(false);
    await session.detach();
  } finally { await context.close(); }
});
