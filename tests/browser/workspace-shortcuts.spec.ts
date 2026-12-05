import { expect } from '@playwright/test';
import type { LibrarySnapshot } from '../../src/shared/library';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';
import { openChatTool } from './chat-tools';
import { navigateWorkspace } from './workspace-navigation';
import { selectLibraryCategory } from './library-card-helpers';

test('Impersonate shortcut acts on the Story draft without submitting it or repeating while held', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  const input = page.getByLabel('Your next turn');
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  await f.setMode('hold');
  await input.fill('Let Mira go first.');
  await input.dispatchEvent('keydown', { key: 'i', code: 'KeyI', ctrlKey: true, isComposing: true });
  await input.press('Control+Shift+i');
  await expect(panel).toBeHidden();
  await input.press('Control+i');
  await expect(panel).toBeVisible();
  await input.dispatchEvent('keydown', { key: 'i', code: 'KeyI', ctrlKey: true, repeat: true });
  await f.write('/__test/finish', {});
  await expect(panel.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
  expect(await f.calls()).toHaveLength(1);
  expect((await f.state()).turns).toHaveLength(1);
  await expect(input).toHaveValue('Let Mira go first.');
});

test('save shortcut in Chat settings updates the baseline without leaving the editor', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  await openChatTool(page, 'Chat settings');
  const title = page.getByLabel('Chat title', { exact: true });
  await title.fill('First saved title');
  await page.route('**/api/chats/' + f.chatId + '/selections', route => route.fulfill({
    status: 409, json: { message: 'Save was rejected.' },
  }), { times: 1 });
  await title.press('Meta+s');
  await expect(page.getByRole('alert')).toContainText('Save was rejected.');
  await expect(title).toHaveValue('First saved title');
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  expect((await f.state()).settings.title).not.toBe('First saved title');
  await title.press('Meta+s');
  await expect.poll(async () => (await f.state()).settings.title).toBe('First saved title');
  await expect(title).toBeVisible();
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Save and return' })).toBeEnabled();

  await title.fill('Second saved title');
  await title.press('Control+s');
  await expect.poll(async () => (await f.state()).settings.title).toBe('Second saved title');
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: 'Return without saving' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByLabel('Your next turn')).toBeVisible();
});

test('saving a new Library editor in place can update the same record again', async ({ page }) => {
  await setupScene(page, 'Mira waits.');
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Personas');
  await page.getByRole('button', { name: 'New persona' }).click();
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  const read = async (): Promise<LibrarySnapshot> => page.request.get('/api/library').then(response => response.json());
  await name.fill('Saved persona');
  await name.press('Control+s');
  await expect.poll(async () => (await read()).personas.find(persona => persona.name === 'Saved persona')?.id).toBeTruthy();
  const id = (await read()).personas.find(persona => persona.name === 'Saved persona')!.id;
  await expect(name).toBeVisible();
  await expect(name).toHaveValue('Saved persona');
  const revision = (await read()).revision;
  await name.fill(' Saved persona ');
  const noOp = page.waitForResponse(response => response.url().endsWith('/api/library/' + id) && response.request().method() === 'PUT');
  await name.press('Control+s');
  expect((await noOp).ok()).toBe(true);
  await expect(name).toHaveValue('Saved persona');
  expect((await read()).revision).toBe(revision);
  await name.fill('Revised persona');
  await name.press('Meta+s');
  await expect.poll(async () => (await read()).personas.find(persona => persona.id === id)?.name).toBe('Revised persona');
  await expect(name).toBeVisible();
  await expect((await read()).personas.filter(persona => /Saved persona|Revised persona/.test(persona.name))).toHaveLength(1);
});

test('keeps the active Lorebook entry across a save in place', async ({ page }) => {
  await setupScene(page, 'Mira waits.');
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Lorebooks');
  await page.getByRole('button', { name: 'New lorebook', exact: true }).click();
  await page.getByLabel('Book name', { exact: true }).fill('Shortcut atlas');
  const entry = page.getByLabel('Entry name', { exact: true });
  for (const marker of ['First marker', 'Second marker']) {
    await page.getByRole('button', { name: 'Add entry', exact: true }).click();
    await entry.fill(marker);
    await page.getByLabel('Lore content', { exact: true }).fill(marker + ' content.');
  }
  await entry.press('Control+s');
  const read = async (): Promise<LibrarySnapshot> => page.request.get('/api/library').then(response => response.json());
  await expect.poll(async () => (await read()).lorebooks.find(book => book.name === 'Shortcut atlas')?.entries.length).toBe(2);
  await expect(entry).toHaveValue('Second marker');
  await entry.fill('Updated second marker');
  await entry.press('Enter');
  await expect(entry).not.toBeFocused();
  await expect(entry).toHaveValue('Updated second marker');
  expect((await read()).lorebooks.find(book => book.name === 'Shortcut atlas')?.entries.map(item => item.name))
    .toEqual(['First marker', 'Second marker']);
  await entry.press('Control+s');
  await expect.poll(async () => (await read()).lorebooks.find(book => book.name === 'Shortcut atlas')?.entries.map(item => item.name))
    .toEqual(['First marker', 'Updated second marker']);
  await expect(entry).toHaveValue('Updated second marker');
});

test('Enter in a Library field ends editing without saving the draft', async ({ page }) => {
  await setupScene(page, 'Mira waits.');
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Personas');
  await page.getByRole('button', { name: 'New persona' }).click();
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  const description = page.getByRole('textbox', { name: 'Persona description', exact: true });
  const read = async (): Promise<LibrarySnapshot> => page.request.get('/api/library').then(response => response.json());
  const revision = (await read()).revision;
  await name.fill('Enter draft');
  await name.press('Enter');
  await expect(name).toHaveValue('Enter draft');
  await expect(name).not.toBeFocused();
  expect((await read()).revision).toBe(revision);

  await description.fill('First line');
  await description.press('End');
  await description.press('Enter');
  await description.pressSequentially('Second line');
  await expect(description).toHaveValue('First line\nSecond line');
  expect((await read()).revision).toBe(revision);

  const save = page.getByRole('button', { name: 'Save', exact: true });
  await save.press('Enter');
  await expect(name).toBeHidden();
  expect((await read()).personas.find(persona => persona.name === 'Enter draft')?.description).toBe('First line\nSecond line');
});

test('Enter in Chat settings keeps the new title as an unsaved draft', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  const savedTitle = (await f.state()).settings.title;
  await openChatTool(page, 'Chat settings');
  const title = page.getByLabel('Chat title', { exact: true });
  await title.fill('Draft chat title');
  await title.press('Enter');
  await expect(title).toHaveValue('Draft chat title');
  await expect(title).not.toBeFocused();
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  expect((await f.state()).settings.title).toBe(savedTitle);
  await title.press('Control+s');
  await expect.poll(async () => (await f.state()).settings.title).toBe('Draft chat title');
  await expect(title).toBeVisible();
});
