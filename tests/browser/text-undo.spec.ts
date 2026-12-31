import { devices, expect, type Locator, type Page } from '@playwright/test';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';
import { navigateWorkspace } from './workspace-navigation';
import { selectLibraryCategory } from './library-card-helpers';

async function select(field: Locator, start: number, end = start) {
  await field.focus();
  await field.evaluate((node: HTMLInputElement | HTMLTextAreaElement, range) => {
    node.setSelectionRange(...range);
  }, [start, end] as const);
}

async function holdBackspace(page: Page) {
  await page.keyboard.down('Backspace');
  // The initial OS repeat delay can be longer than the ordinary grouping interval.
  await page.clock.fastForward(650);
  for (let count = 0; count < 3; count++) await page.keyboard.down('Backspace');
  await page.keyboard.up('Backspace');
}

for (const browserName of ['chromium', 'webkit'] as const) {
  test.describe(browserName, () => {
    test.use({ page: async ({ playwright, baseURL, storageState }, use) => {
      const browser = await playwright[browserName].launch();
      try {
        const device = browserName === 'webkit' ? devices['iPhone 13'] : {};
        await use(await browser.newPage({ ...device, baseURL, storageState }));
      } finally {
        await browser.close();
      }
    } });

    test('undoes a held Backspace in one step and separates deletion bursts after a pause', async ({ page }) => {
      const { chatId } = await setupScene(page);
      await page.clock.install();
      const field = page.getByLabel('Your next turn');
      const text = 'Where is the lantern?';
      await field.pressSequentially(text);
      await holdBackspace(page);
      const shortened = 'Where is the lant';
      await expect(field).toHaveValue(shortened);
      await field.press('ControlOrMeta+z');
      await expect(field).toHaveValue(text);
      await expect.poll(() => field.evaluate((node: HTMLTextAreaElement) => node.selectionStart)).toBe(text.length);
      await field.press('ControlOrMeta+Shift+z');
      await expect(field).toHaveValue(shortened);

      await field.press('Backspace');
      await field.press('Backspace');
      await expect(field).toHaveValue('Where is the la');
      await page.clock.fastForward(650);
      await field.press('Backspace');
      await field.press('Backspace');
      await expect(field).toHaveValue('Where is the ');
      await field.press('ControlOrMeta+z');
      await expect(field).toHaveValue('Where is the la');
      await field.press('ControlOrMeta+z');
      await expect(field).toHaveValue(shortened);
      await field.press('ControlOrMeta+z');
      await expect(field).toHaveValue(text);
      await page.clock.fastForward(650);
      await expect.poll(async () => (await page.request.get(`/api/chats/${chatId}/draft`).then(response => response.json())).text).toBe(text);
    });

    test('undoes Suggested turn Edit as one draft change and saves the restored text', async ({ page }) => {
      const f = await setupScene(page, 'Mira waits.');
      const composer = page.getByLabel('Your next turn');
      const panel = page.getByRole('region', { name: 'Suggested turn' });
      const original = 'Ask Mira about the ferry.\nKeep it brief';
      const suggestion = 'The lantern flickers. 🕯';
      await composer.fill(original);
      await page.getByRole('button', { name: 'Composer actions' }).click();
      await page.getByRole('menuitem', { name: 'Impersonate' }).click();
      await expect(panel).toContainText(suggestion);
      await select(composer, original.length);
      await composer.press('.');
      await select(composer, 4, 8);
      await panel.getByRole('button', { name: 'Edit', exact: true }).click();
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue(suggestion);

      await page.keyboard.press('Control+z');
      await expect(composer).toHaveValue(original + '.');
      expect(await composer.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd])).toEqual([4, 8]);
      await expect.poll(async () => (await page.request.get(`/api/chats/${f.chatId}/draft`).then(response => response.json())).text).toBe(original + '.');
      await page.keyboard.press('Meta+z');
      await expect(composer).toHaveValue(original);
      await page.keyboard.press('Meta+Shift+z');
      await expect(composer).toHaveValue(original + '.');
      await page.keyboard.press('Control+Shift+z');
      await expect(composer).toHaveValue(suggestion);
      await page.keyboard.press('!');
      await expect(composer).toHaveValue(suggestion + '!');
      await page.keyboard.press('ControlOrMeta+z');
      await expect(composer).toHaveValue(suggestion);
      await expect(panel).toBeHidden();
      expect(await f.calls()).toHaveLength(1);
    });

    test('keeps Undo separate across composer documents and ordinary form fields', async ({ page }) => {
      const greeting = 'A bell rings.';
      await setupScene(page, greeting);
      const draft = page.getByLabel('Your next turn');
      await draft.pressSequentially(greeting);
      await page.getByRole('button', { name: 'Edit response', exact: true }).click();
      const edit = page.getByLabel('Edit assistant text');
      await edit.press('ControlOrMeta+z');
      await expect(edit).toHaveValue(greeting);
      await select(edit, 0);
      await edit.press('Delete');
      await edit.press('Delete');
      await expect(edit).toHaveValue('bell rings.');
      await edit.press('ControlOrMeta+z');
      await expect(edit).toHaveValue(greeting);
      await page.getByRole('button', { name: 'Cancel edit', exact: true }).click();
      await expect(draft).toHaveValue(greeting);

      await navigateWorkspace(page, 'Libraries');
      await selectLibraryCategory(page, 'Connections');
      await page.getByRole('button', { name: 'Opening connection', exact: true }).click();
      const name = page.getByLabel('Name', { exact: true });
      const endpoint = page.getByLabel('API base URL');
      const originalEndpoint = await endpoint.inputValue();
      await select(name, 'Opening connection'.length);
      await name.pressSequentially(' test');
      await select(endpoint, originalEndpoint.length);
      await endpoint.press('Backspace');
      await endpoint.press('Backspace');
      await expect(endpoint).toHaveValue(originalEndpoint.slice(0, -2));
      expect(await endpoint.evaluate(node => node.ownerDocument.execCommand('undo'))).toBe(true);
      await expect(endpoint).toHaveValue(originalEndpoint);
      await expect(endpoint).toBeFocused();
      await expect(name).toHaveValue('Opening connection test');
      expect(await endpoint.evaluate(node => node.ownerDocument.execCommand('redo'))).toBe(true);
      await expect(endpoint).toHaveValue(originalEndpoint.slice(0, -2));
      await expect(endpoint).toBeFocused();
      await expect(name).toHaveValue('Opening connection test');
      await name.press('ControlOrMeta+z');
      await expect(name).toHaveValue('Opening connection');
    });

    test('separates typing after a caret move and clears Redo after a new edit', async ({ page }) => {
      await setupScene(page);
      const field = page.getByLabel('Your next turn');
      await field.pressSequentially('the ferry');
      await select(field, 0);
      await field.pressSequentially('Mira sees ');
      await expect(field).toHaveValue('Mira sees the ferry');
      await field.press('ControlOrMeta+z');
      await expect(field).toHaveValue('the ferry');
      await field.press('ControlOrMeta+z');
      await expect(field).toHaveValue('');
      await field.press('ControlOrMeta+Shift+z');
      await expect(field).toHaveValue('the ferry');
      await field.pressSequentially(' departs');
      await field.press('ControlOrMeta+Shift+z');
      await expect(field).toHaveValue('the ferry departs');
    });
  });
}

test('undoes a committed IME composition without removing preceding typing', async ({ page }) => {
  await setupScene(page);
  const field = page.getByLabel('Your next turn');
  await field.pressSequentially('Mira: ');
  const keyboard = await page.context().newCDPSession(page);
  try {
    await keyboard.send('Input.imeSetComposition', { text: 'とう', selectionStart: 2, selectionEnd: 2 });
    await keyboard.send('Input.imeSetComposition', { text: '灯台', selectionStart: 2, selectionEnd: 2 });
    await keyboard.send('Input.insertText', { text: '灯台' });
  } finally {
    await keyboard.detach();
  }
  await expect(field).toHaveValue('Mira: 灯台');
  await field.press('ControlOrMeta+z');
  await expect(field).toHaveValue('Mira: ');
  await field.press('ControlOrMeta+Shift+z');
  await expect(field).toHaveValue('Mira: 灯台');
});
