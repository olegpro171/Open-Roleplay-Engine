import { expect, type Page } from '@playwright/test';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { quadrantPicture } from '../support/pictures';
import { seedTranscript } from '../support/transcript-fixture';
import { test } from './isolated-app';

async function signIn(page: Page) {
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await expect(page.getByRole('article', { name: 'Turn 1', exact: true })).toBeVisible();
}

async function dragging(page: Page, ...files: Buffer[]) {
  return page.evaluateHandle(contents => {
    const data = new DataTransfer();
    for (const [index, bytes] of contents.entries()) {
      data.items.add(new File([Uint8Array.from(bytes)], `scene-${index}.png`, { type: 'image/png' }));
    }
    return data;
  }, files.map(bytes => Array.from(bytes)));
}

test('appends pictures to the saved message in order and keeps the draft, edits and other replies separate', async ({ page, browserApp }) => {
  const { store } = browserApp;
  const initial = store.writeManual('main', { requestId: crypto.randomUUID(), revision: store.snapshot().revision,
    user: 'Knock.', assistant: 'Footsteps.' });
  store.writeManual('main', { requestId: crypto.randomUUID(), revision: initial.revision, turnId: initial.turnId, select: false, text: 'Silence.' });
  await signIn(page);
  const png = await quadrantPicture();
  const draft = page.getByRole('textbox', { name: 'Your next turn' });
  await draft.fill('Unsaved words.');
  const turn = page.getByRole('article', { name: 'Turn 1' });
  const player = turn.locator('.user');
  const reply = turn.locator('.assistant');
  const dataTransfer = await dragging(page, png, await quadrantPicture('jpeg', 6));
  await draft.dispatchEvent('drop', { dataTransfer });
  await reply.dispatchEvent('dragover', { dataTransfer });
  await reply.dispatchEvent('drop', { dataTransfer });
  const images = reply.locator('img');
  await expect(images).toHaveCount(2);
  await expect.poll(() => images.evaluateAll(nodes => nodes.map(node => (node as HTMLImageElement).naturalWidth))).toEqual([400, 200]);
  const original = store.snapshot().turns[0];
  expect(original.user.text).toBe('Knock.');
  expect(original.assistant.text).toMatch(/^Footsteps\.\n\n!\[\]\(ore-image:[a-f0-9-]+\)\n\n!\[\]\(ore-image:[a-f0-9-]+\)$/u);
  await expect(draft).toHaveValue('Unsaved words.');
  await turn.getByRole('button', { name: 'Next response' }).click();
  await expect(reply).toHaveText(/Silence\./);
  await expect(images).toHaveCount(0);
  await turn.getByRole('button', { name: 'More turn actions' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Attach picture to input' }).press('Enter');
  await (await chooser).setFiles({ name: 'gate.png', mimeType: 'image/png', buffer: png });
  await expect(player.locator('img')).toBeVisible();
  await turn.getByRole('button', { name: 'Previous response' }).click();
  await expect(images).toHaveCount(2);
  await page.reload();
  await expect(images).toHaveCount(2);
  await expect(player.locator('img')).toBeVisible();
  const removed = await images.last().getAttribute('src');
  if (!removed) throw new Error('Missing preview');
  await turn.getByRole('button', { name: 'Edit response' }).click();
  const editor = page.getByLabel('Edit assistant text');
  await expect(editor).toHaveValue(original.assistant.text);
  const [prose, picture] = original.assistant.text.split('\n\n');
  const edited = picture + '\n\n' + prose;
  await editor.fill(edited);
  await page.getByRole('button', { name: 'Save edit', exact: true }).click();
  await expect(images).toHaveCount(1);
  await expect(reply.locator('p').first().locator('img')).toBeVisible();
  expect(store.snapshot().turns[0].assistant.text).toBe(edited);
  expect((await page.request.get(removed)).status()).toBe(404);
  await expect(player.locator('img')).toBeVisible();
  await expect(draft).toHaveValue('Unsaved words.');
  expect(await page.request.get('/__test/requests').then(response => response.json())).toEqual([]);
});

test('reports placement failures and retries the original command after a lost acknowledgement', async ({ page, browserApp }, testInfo) => {
  const { store } = browserApp;
  const input = 'The door opens.\n\n```md\nexample';
  seedTranscript(store, store.snapshot().revision, 'main', [{ user: input, assistant: 'A lantern flickers.', complete: true }]);
  await signIn(page);
  const turn = page.getByRole('article', { name: 'Turn 1' });
  const player = turn.locator('.user');
  const reply = turn.locator('.assistant');
  const dataTransfer = await dragging(page, await quadrantPicture());
  await player.dispatchEvent('drop', { dataTransfer });
  await expect(page.getByRole('alert')).toContainText('Close any open Markdown code block');
  expect(store.snapshot().turns[0].user.text).toBe(input);
  await page.getByRole('alert').getByRole('button', { name: 'Dismiss' }).click();

  const uploads: string[] = [];
  await page.route('**/turns/*/pictures?*', async route => {
    uploads.push(route.request().url());
    if (uploads.length > 1) return route.continue();
    const result = await route.fetch();
    expect(result.ok()).toBe(true);
    await route.abort();
  });
  await reply.dispatchEvent('drop', { dataTransfer });
  const retry = page.getByRole('alert').getByRole('button', { name: 'Retry' });
  await expect(retry).toBeEnabled();
  const first = store.snapshot().turns[0];
  expect(first.assistant.text).toContain('![](ore-image:');
  await retry.click();
  await expect(retry).toHaveCount(0);
  expect(uploads).toEqual([uploads[0], uploads[0]]);
  expect(store.snapshot().turns[0]).toEqual(first);
  await expect(reply.locator('img')).toBeVisible();

  for (const theme of themeSchema.options) {
    const path = '/api/application/appearance';
    const current = appearanceStatusSchema.parse(await page.request.get(path).then(r => r.json()));
    const saved = await page.request.put(path, { headers: { Origin: browserApp.url },
      data: { revision: current.revision, settings: { ...current.settings, theme } } });
    expect(saved.ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 850 });
      await reply.dispatchEvent('dragover', { dataTransfer });
      await expect(reply).toHaveCSS('outline-style', 'dashed');
      await expect(reply.locator('img')).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`${theme}-drop-${width}.png`) });
      await reply.dispatchEvent('dragleave', { dataTransfer });
      await expect(reply).toHaveCSS('outline-style', 'none');
      await turn.getByRole('button', { name: 'More turn actions' }).click();
      const attach = page.getByRole('menuitem', { name: 'Attach picture to response' });
      await expect(attach).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: testInfo.outputPath(`${theme}-picker-${width}.png`) });
      await page.keyboard.press('Escape');
    }
  }
});
