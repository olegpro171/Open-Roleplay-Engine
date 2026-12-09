import { navigateWorkspace } from './workspace-navigation';
import { defaultPrompt } from '../../src/shared/library';
import { expect } from '@playwright/test';
import { themeSchema } from '../../src/shared/appearance';
import { setupScene as setup } from './scene-fixture';
import type { RequestBody } from '../../src/shared/contracts';
import { test } from './isolated-app';
import { openChatTool, revealRequestJson } from './chat-tools';
import { selectLibraryCategory } from './library-card-helpers';

const reply = 'The lantern flickers. 🕯';
const original = 'Mira waits by the dock.';

test.describe(() => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('keeps the opening action on the text baseline with a larger touch target', async ({ page }) => {
    const { calls, setMode } = await setup(page);
    const opening = (name: string) => page.getByRole('button', { name, exact: true });
    const checkLineHeight = async (name: string) => {
      await expect(opening(name)).toBeEnabled();
      const { height, lineHeight } = await opening(name).evaluate(button => {
        const paragraph = button.closest('p');
        if (!paragraph) throw new Error('Missing opening paragraph');
        return { height: button.getBoundingClientRect().height, lineHeight: Number.parseFloat(getComputedStyle(paragraph).lineHeight) };
      });
      expect(height).toBeLessThanOrEqual(lineHeight + 1);
    };
    await checkLineHeight('generate an opening');

    await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
    await page.reload();
    const russian = 'сгенерируйте начальную сцену';
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await checkLineHeight(russian);
    }
    await setMode('hold-first-token');
    const button = await opening(russian).boundingBox();
    if (!button) throw new Error('Missing opening action');
    await page.touchscreen.tap(button.x + button.width / 2, button.y + button.height / 2 + 19);
    await expect.poll(async () => (await calls()).length).toBe(1);
  });
});

test('previews an opening, retries provider failures through the response selector and preserves the next draft', async ({ page }) => {
  const { state, calls, setMode, write } = await setup(page);

  const open = page.getByRole('button', { name: 'generate an opening', exact: true });
  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  await expect(open).toBeEnabled();
  await openChatTool(page, 'Request inspector');
  await page.getByRole('tab', { name: 'Request', exact: true }).click();
  const preview: RequestBody = JSON.parse(await (await revealRequestJson(page)).inputValue());
  expect(preview.messages.filter(part => part.role === 'user')).toEqual([{ role: 'user', content: defaultPrompt.openingInstruction?.replaceAll('{{user}}', 'You') }]);
  expect(await calls()).toEqual([]);

  await navigateWorkspace(page, 'Story');
  await composer.fill('Keep this as my reply to the opening.');
  await setMode(400);
  await open.focus();
  await page.keyboard.press('Enter');
  const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
  const next = turn.getByRole('button', { name: 'Next response', exact: true });
  const version = turn.getByRole('textbox', { name: 'Response version', exact: true });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const status = turn.getByRole('status');
  await expect(status).toHaveText(/The provider could not accept the request \(HTTP 400\)/);
  await expect(send).toBeDisabled();
  await expect(open).toHaveCount(0);
  await expect(turn.getByRole('button', { name: 'Edit input', exact: true })).toHaveCount(0);
  const pending = (await state()).turns[0];
  expect(pending).toMatchObject({ complete: false, user: { text: '' }, assistant: { text: '' } });
  expect((await calls())[0].body).toEqual(preview);
  await page.reload();
  await expect(composer).toHaveValue('Keep this as my reply to the opening.');
  await expect(version).toHaveValue('0');
  await expect(next).toBeEnabled();
  // The provider transport rejects redirects and the opening stays pending.
  await setMode(302);
  await next.click();
  await expect(status.getByText('Response stopped', { exact: true })).toBeVisible();
  await expect(status.getByText('ORE could not connect to the provider or lost the connection before the response finished.', { exact: true })).toBeVisible();
  expect((await state()).generations[0]).toMatchObject({ status: 'failed', request: { response: { failure: 'transport_error' } } });
  await expect(version).toHaveValue('0');
  await expect(next).toBeEnabled();
  await setMode('hold-first-token');
  await next.focus();
  await page.keyboard.press('Enter');
  await expect(turn.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
  await expect(version).toHaveValue('1');
  await expect(next).toBeDisabled();
  await expect.poll(async () => (await calls()).length).toBe(3);
  await write('/__test/finish', {});
  await expect(turn.getByText('The lantern', { exact: true })).toBeVisible();
  await write('/__test/finish', {});
  await expect(turn.getByText(reply, { exact: true })).toBeVisible();
  await expect(status).toHaveCount(0);
  await expect(send).toBeEnabled();
  await expect(composer).toHaveValue('Keep this as my reply to the opening.');
  const saved = await state();
  expect(saved.turns).toHaveLength(1);
  expect(saved.turns[0]).toMatchObject({ id: pending.id, complete: true, user: { text: '' }, assistant: { text: reply } });
  expect(saved.generations[0].request?.body).toEqual(preview);
  expect((await calls()).map(call => call.body)).toEqual([preview, preview, preview]);
});

test('edits the opening instruction and regenerates a greeting without losing it', async ({ page }, testInfo) => {
  const { state, calls, setTheme } = await setup(page, original);
  const openPrompt = async () => {
    await navigateWorkspace(page, 'Libraries');
    await selectLibraryCategory(page, 'Prompts');
    await page.getByRole('button', { name: defaultPrompt.name, exact: true }).click();
    await page.getByRole('tab', { name: 'Action instructions', exact: true }).click();
    await page.getByRole('tabpanel', { name: 'Action instructions', exact: true }).getByText('Opening scene', { exact: true }).click();
  };
  const setting = page.getByRole('textbox', { name: 'Opening scene instruction', exact: true });
  for (const theme of themeSchema.options) {
    await setTheme(theme);
    await openPrompt();
    await expect(setting).toHaveValue(defaultPrompt.openingInstruction ?? '');
    for (const width of [1440, 801, 800, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await setting.scrollIntoViewIfNeeded();
      await expect(setting).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (width === 1440 || width === 390) {
        await page.screenshot({ path: testInfo.outputPath(`opening-editor-${theme}-${width}.png`) });
      }
    }
  }
  const custom = 'Open with {{char}} addressing {{user}} about the delayed ferry.';
  await setting.fill(custom);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(setting).toHaveCount(0);
  await page.reload();
  await openPrompt();
  await expect(setting).toHaveValue(custom);
  await navigateWorkspace(page, 'Story');

  const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
  await expect(turn.getByText(original, { exact: true })).toBeVisible();
  await turn.getByRole('button', { name: 'Next response', exact: true }).click();
  await expect(turn.getByText(reply, { exact: true })).toBeVisible();
  const [call] = await calls();
  expect(call.body.messages.filter(part => part.role !== 'system')).toEqual([
    { role: 'user', content: 'Open with Mira addressing You about the delayed ferry.' },
  ]);
  const saved = await state();
  expect(saved.turns[0].variants?.map(variant => variant.text)).toEqual([original, reply]);
  expect(saved.generations[0].request?.body).toEqual(call.body);
  await turn.getByRole('button', { name: 'Previous response', exact: true }).click();
  await expect(turn.getByText(original, { exact: true })).toBeVisible();
});
