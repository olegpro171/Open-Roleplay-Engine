import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { z } from 'zod';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { test } from './isolated-app';
import { openChatTool } from './chat-tools';
import { selectLibraryCategory } from './library-card-helpers';
import { setupScene } from './scene-fixture';
import { navigateWorkspace } from './workspace-navigation';

for (const scope of ['chat', 'branch']) {
  test(`Delete ${scope} preserves a draft autosaved in another browser during confirmation`, async ({ page, browser, browserApp }, testInfo) => {
    test.setTimeout(60_000);
    const { store } = browserApp;
    const { chatId, write, calls } = await setupScene(page, 'The ferry arrives.');
    const { id } = z.object({ id: z.string() }).parse(await write(`/api/chats/${chatId}/branches`, {
      revision: store.chatHeader(chatId).revision, requestId: randomUUID(), name: 'Late crossing',
    }));
    const members = () => store.libraries().chats.filter(branch => branch.groupId === chatId)
      .map(({ id, revision }) => ({ id, revision }));
    const before = members();
    expect(before).toHaveLength(2);
    const whole = scope === 'chat';
    const path = whole ? `/api/chats/${chatId}` : `/api/chats/${id}/branch`;
    const name = whole ? 'The overdue ferry' : 'Late crossing';
    const label = whole ? 'Delete chat' : 'Delete branch';
    const actions = page.getByRole('button', { name: `Actions for ${name}`, exact: true });
    const dialog = page.getByRole('dialog', { name: label + '?', exact: true });
    const deletes: string[] = [];
    page.on('request', request => {
      if (request.method() === 'DELETE') deletes.push(new URL(request.url()).pathname);
    });
    async function review() {
      await actions.click();
      await page.getByRole('menuitem', { name: label, exact: true }).click();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('heading')).toBeFocused();
    }
    async function confirm() {
      const response = page.waitForResponse(r => r.request().method() === 'DELETE' && new URL(r.url()).pathname === path);
      await page.keyboard.press('Enter');
      return response;
    }
    if (whole) {
      await navigateWorkspace(page, 'Libraries');
      await selectLibraryCategory(page, 'Chats');
    } else await openChatTool(page, 'Chat branches');
    const initial = page.waitForResponse(r => new URL(r.url()).pathname === path + '/deletion-impact');
    await review();
    const { token } = z.object({ token: z.string().length(64) }).parse(await (await initial).json());
    await expect(dialog).not.toContainText('draft');
    const text = 'Keep the ferryman at the dock.';
    const storageState = await page.context().storageState();
    const writer = await browser.newPage({ storageState });
    try {
      await writer.addInitScript(branch => localStorage.setItem('roleplay-chat', branch), id);
      await writer.goto(browserApp.url);
      await expect(writer.getByText('The ferry arrives.', { exact: true })).toBeVisible();
      if (whole) await writer.getByLabel('Your next turn').fill(text);
      else {
        await writer.getByRole('button', { name: 'Regenerate…', exact: true }).click();
        await writer.getByRole('dialog', { name: 'Regenerate', exact: true }).getByRole('textbox').fill(text);
      }
      const draft = () => (whole ? store.drafts : store.regenerationDrafts).read(id).text;
      await expect.poll(draft).toBe(text);
      expect(members()).toEqual(before);
      const response = await confirm();
      expect(response.request().postDataJSON()).toMatchObject({ token });
      expect(response.status()).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'deletion_review_changed' });
      await expect(page.getByRole('alert')).toContainText('Review the deletion again');
      expect(members()).toEqual(before);
      expect(draft()).toBe(text);
      if (whole) await page.getByRole('dialog', { name: 'Warning' }).getByRole('button', { name: 'Dismiss' }).click();
    } finally { await writer.close(); }

    for (const theme of themeSchema.options) {
      const appearance = '/api/application/appearance';
      const { revision, settings } = appearanceStatusSchema.parse(await page.request.get(appearance).then(r => r.json()));
      await write(appearance, { revision, settings: { ...settings, theme } }, 'PUT');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 800 });
        await review();
        await expect(dialog).toContainText('drafts');
        await expect(dialog).not.toContainText(text);
        await expect(dialog.getByRole('button', { name: label })).toBeInViewport({ ratio: 1 });
        await dialog.screenshot({ path: testInfo.outputPath(`delete-${scope}-${theme}-${width}.png`) });
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(actions).toBeFocused();
      }
    }
    expect(deletes).toEqual([path]);
    expect(members()).toEqual(before);
    await review();
    expect((await confirm()).ok()).toBe(true);
    expect(deletes).toEqual([path, path]);
    expect(members()).toEqual(whole ? [] : before.filter(branch => branch.id === chatId));
    expect(await calls()).toHaveLength(0);
  });
}

test('a delayed or incomplete deletion review cannot arm a later visit to Chats', async ({ page, browserApp }, testInfo) => {
  const { chatId, calls } = await setupScene(page);
  const text = 'Unsold ferry tickets.';
  await page.getByLabel('Your next turn').fill(text);
  await expect.poll(() => browserApp.store.drafts.read(chatId).text).toBe(text);
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  await navigateWorkspace(page, 'Библиотека');
  const category = (name: string) => selectLibraryCategory(page, name, 'Разделы библиотеки');
  await category('Чаты');
  const actions = page.getByRole('button', { name: 'Действия: The overdue ferry', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Удалить чат?', exact: true });
  async function review() {
    await actions.click();
    await page.getByRole('menuitem', { name: 'Удалить чат', exact: true }).click();
  }
  const path = `**/api/chats/${chatId}/deletion-impact`;
  const deletes: string[] = [];
  page.on('request', request => { if (request.method() === 'DELETE') deletes.push(request.url()); });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(path, async route => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    const pending = page.waitForRequest(path);
    await review();
    await pending;
    await expect(actions).toBeDisabled();
    await expect(dialog).toHaveCount(0);
    await category('Персоны');
    await category('Чаты');
    await expect(actions).toBeDisabled();
  } finally { release(); }
  await expect(actions).toBeEnabled();
  await expect(dialog).toHaveCount(0);
  await page.route(path, route => route.fulfill({ json: { hasDrafts: true } }), { times: 1 });
  await review();
  const warning = page.getByRole('dialog', { name: 'Предупреждение' });
  await expect(warning.getByRole('alert')).toHaveText('Запрос завершился ошибкой.');
  await expect(dialog).toHaveCount(0);
  await warning.getByRole('button', { name: 'Закрыть' }).click();
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 740 });
    await review();
    await expect(dialog).toContainText('сохранёнными черновиками');
    await expect(dialog).not.toContainText(text);
    await expect(dialog.getByRole('button', { name: 'Удалить чат' })).toBeInViewport({ ratio: 1 });
    await dialog.screenshot({ path: testInfo.outputPath(`delete-single-ru-${width}.png`) });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
  expect(deletes).toEqual([]);
  expect(browserApp.store.drafts.read(chatId).text).toBe(text);
  expect(await calls()).toHaveLength(0);
});
