import { expect } from '@playwright/test';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';
import { navigateWorkspace } from './workspace-navigation';
import { selectLibraryCategory } from './library-card-helpers';
import { openChatTool } from './chat-tools';

for (const width of [1280, 390]) for (const keepOpen of [true, false]) test(`Chat settings stays still while a committed ${keepOpen ? 'shortcut' : 'Save and return'} awaits acknowledgement at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const scene = await setupScene(page);
  await openChatTool(page, 'Chat settings');
  const title = page.getByLabel('Chat title', { exact: true });
  await title.fill('Confirmed title');
  const before = await title.boundingBox();
  let acknowledge!: () => void;
  const gate = new Promise<void>(resolve => { acknowledge = resolve; });
  await page.route('**/api/chats/' + scene.chatId + '/selections', async route => {
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    if (keepOpen) await title.press('Meta+s');
    else await page.getByRole('button', { name: 'Save and return' }).click();
    await expect(page.locator('.chat-settings-meta')).toContainText('Confirmed title');
    expect(await title.boundingBox()).toEqual(before);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } finally { acknowledge(); }
  if (!keepOpen) {
    await expect(page.getByLabel('Your next turn')).toBeVisible();
    return;
  }
  await expect(page.getByRole('button', { name: 'Save and return' })).toBeEnabled();
  expect(await title.boundingBox()).toEqual(before);
  await title.fill('Keep this draft');
  const snapshot = await scene.state();
  const { connectionId, promptId, targetInputTokens, characterId } = snapshot.settings;
  await scene.write('/api/chats/' + scene.chatId + '/selections', { revision: snapshot.revision,
    settings: { title: 'External edit', connectionId, promptId, targetInputTokens, characterId, personaId: null, lorebookId: null, contextPresetId: null } }, 'PUT');
  const conflict = page.getByRole('dialog', { name: 'Warning' });
  await expect(conflict).toContainText('This chat changed.');
  await conflict.getByRole('button', { name: 'Dismiss' }).click();
  await expect(title).toHaveValue('Keep this draft');
  await expect(page.getByRole('button', { name: 'Save and return' })).toBeDisabled();
  expect(await title.boundingBox()).toEqual(before);
});

for (const editor of [
  { section: 'Personas', create: 'New persona', field: 'Name', kind: 'personas' },
  { section: 'Characters', create: 'New character', field: 'Name', kind: 'characters' },
  { section: 'Lorebooks', create: 'New lorebook', field: 'Book name', kind: 'lorebooks' },
] as const) test(`${editor.section} keeps the editor quiet while its own save is published`, async ({ page }) => {
  await setupScene(page);
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, editor.section);
  await page.getByRole('button', { name: editor.create, exact: true }).click();
  const field = page.getByLabel(editor.field, { exact: true });
  const name = 'Keep ' + editor.section;
  await field.fill(name);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/library', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  });
  const observedSave = page.waitForResponse(async response => {
    if (response.request().method() !== 'GET' || !response.url().includes('/api/library?') || !response.ok()) return false;
    const library = await response.json();
    return Array.isArray(library[editor.kind]) && library[editor.kind].some((item: { name: string }) => item.name === name);
  });
  try {
    await field.press('Meta+s');
    await observedSave;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText(/^The library changed\.|^Acknowledgement uncertain\./)).toHaveCount(0);
  } finally { release(); }
  await expect(field).toBeEnabled();
  await expect(field).toHaveValue(name);
  await expect(page.getByText(/^Character saved\./)).toHaveCount(0);
});

test('a conflict warning stays readable and dismissible across themes and viewports', async ({ page }, testInfo) => {
  const scene = await setupScene(page);
  await openChatTool(page, 'Chat settings');
  await page.getByLabel('Chat title', { exact: true }).fill('Retained draft');
  const state = await scene.state();
  await scene.write('/api/chats/' + scene.chatId + '/selections', { revision: state.revision,
    settings: { title: 'Remote edit', connectionId: state.settings.connectionId, promptId: state.settings.promptId,
      targetInputTokens: state.settings.targetInputTokens, characterId: state.settings.characterId, personaId: null, contextPresetId: null, lorebookId: null } }, 'PUT');
  const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
  for (const theme of ['dark', 'light', 'midnight-black', 'porcelain']) {
    const appearance = await page.request.get('/api/application/appearance').then(response => response.json());
    await scene.write('/api/application/appearance', { revision: appearance.revision, settings: { ...appearance.settings, theme } }, 'PUT');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 840 });
      await expect(warning).toBeInViewport({ ratio: 1 });
      await expect(warning.getByRole('button', { name: 'Dismiss' })).toBeInViewport({ ratio: 1 });
      expect(await warning.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(theme + '-' + width + '.png') });
    }
  }
  await page.keyboard.press('Escape');
  await expect(warning).toHaveCount(0);
  await expect(page.getByLabel('Chat title', { exact: true })).toHaveValue('Retained draft');
});
