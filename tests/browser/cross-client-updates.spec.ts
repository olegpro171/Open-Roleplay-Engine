import { expect } from '@playwright/test';
import type { ChatSnapshot } from '../../src/shared/contracts';
import { openChatTool, revealRequestJson } from './chat-tools';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';

async function updateSettings(scene: Awaited<ReturnType<typeof setupScene>>, changes: Partial<Pick<ChatSnapshot['settings'], 'targetInputTokens' | 'title'>>) {
  const { revision, settings } = await scene.state();
  const { title, targetInputTokens, characterId, personaId, connectionId, contextPresetId, promptId, memoryMode } = settings;
  await scene.write(`/api/chats/${scene.chatId}/selections`, { revision, settings: {
    title, targetInputTokens, characterId, personaId, connectionId, contextPresetId, promptId, memoryMode, ...changes,
  } }, 'PUT');
}

test('Memory preserves a local choice while adopting another client’s input target', async ({ page }) => {
  const scene = await setupScene(page);
  await openChatTool(page, 'Inspect memory');
  await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
  const before = await scene.state();
  const mode = before.settings.memoryMode === 'maximum' ? 'target' : 'maximum';
  const radio = page.getByRole('radio', { name: mode === 'maximum' ? 'Maximum compression' : 'Fit input target', exact: true });
  await radio.check();
  await updateSettings(scene, { targetInputTokens: 21345 });
  await expect(page.getByLabel('Input target', { exact: true })).toHaveValue('21345');
  await expect(radio).toBeChecked();
  await page.locator('.memory-selection').getByRole('button', { name: 'Save' }).click();
  await expect.poll(async () => (await scene.state()).settings).toMatchObject({ targetInputTokens: 21345, memoryMode: mode });
});

test('Chat settings adopts remote changes until the owner edits a field', async ({ page }) => {
  const scene = await setupScene(page);
  await openChatTool(page, 'Chat settings');
  const title = page.getByLabel('Chat title', { exact: true });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await updateSettings(scene, { title: 'The northern bank' });
  await expect(title).toHaveValue('The northern bank');
  await expect(save).toBeEnabled();
  await title.fill('Local unfinished title');
  await updateSettings(scene, { title: 'The southern bank' });
  await expect(save).toBeDisabled();
  await expect(title).toHaveValue('Local unfinished title');
});

test('the inspector withdraws an obsolete preview and retries the failed draft read', async ({ page }) => {
  const { chatId, write, calls } = await setupScene(page);
  await page.getByLabel('Your next turn').fill('Original moonlit crossing');
  await openChatTool(page, 'Request inspector');
  await page.getByRole('tab', { name: 'Request' }).click();
  const body = await revealRequestJson(page);
  await expect(body).toHaveValue(/Original moonlit crossing/);
  const path = `/api/chats/${chatId}/draft`;
  const draft = await page.request.get(path).then(response => response.json());
  await page.route('**' + path, route => route.fulfill({ status: 503, json: { error: 'unavailable' } }), { times: 1 });
  await write(path, {
    baseRevision: draft.revision, edit: { editorId: crypto.randomUUID(), sequence: 1 }, text: 'Different next turn',
  }, 'PUT');
  const retry = page.getByRole('button', { name: 'Retry preview' });
  await expect(retry).toBeVisible();
  await expect(body).toHaveCount(0);
  await retry.click();
  await expect(await revealRequestJson(page)).toHaveValue(/Different next turn/);
  await expect(body).not.toHaveValue(/Original moonlit crossing/);
  expect(await calls()).toHaveLength(0);
});

test('Pinned turns drops an unpinned row after a remote text edit', async ({ page }) => {
  const { chatId, write, state } = await setupScene(page, 'The ferry returns.');
  const before = await state();
  const path = `/api/chats/${chatId}/turns/${before.turns[0].id}`;
  await write(path + '/pin', { revision: before.revision, pinned: true }, 'PUT');
  await openChatTool(page, 'Pinned turns');
  const dialog = page.getByRole('dialog', { name: 'Pinned turns' });
  await dialog.getByRole('button', { name: 'Unpin', exact: true }).click();
  const pin = dialog.getByRole('button', { name: 'Pin', exact: true });
  await expect(pin).toBeEnabled();
  const response = await page.request.patch(path + '/assistant', {
    headers: { Origin: new URL(page.url()).origin },
    data: { revision: (await state()).revision, text: 'The ferry departs.' },
  });
  expect(response.ok(), await response.text()).toBe(true);
  await expect(dialog).toBeVisible();
  await expect(pin).toHaveCount(0);
  await expect(dialog).not.toContainText('The ferry returns.');
});
