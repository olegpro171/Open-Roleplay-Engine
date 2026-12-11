import { navigateWorkspace } from './workspace-navigation';
import { openMemorySection, openChatTool } from './chat-tools';
import { expect } from '@playwright/test';
import { test } from './isolated-app';
import type { ChatSnapshot } from '../../src/shared/contracts';
import type { LibrarySnapshot } from '../../src/shared/library';
import { defaultContextPreset, type ContextJobProgress, type PreparationDeletionPreview } from '../../src/shared/context';
import { countText } from '../../src/core/tokens';
import { createCompactPrompt } from './compact-prompt';

test('inspects alternate identities and old versions without timeline collisions on desktop and phone', async ({ page, request, browserApp }, testInfo) => {
  const { endpoint } = await request.get('/__test/endpoint').then(response => response.json());
  await request.post('/__test/mode', { data: { mode: 'normal' } });
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  const command = async (url: string, data: unknown, method = 'POST') => {
    const response = await page.request.fetch(url, { method, headers: { Origin: browserApp.url }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const libraries = () => page.request.get('/api/library').then(response => response.json() as Promise<LibrarySnapshot>);
  const connection = await command('/api/library', { revision: (await libraries()).revision, kind: 'connections', data: { name: 'Alternative inspector', endpoint, model: 'synthetic-summary', contextWindow: 100_000, maxOutputTokens: 1_000, customParameters: {} } });
  const preset = await command('/api/library', { revision: (await libraries()).revision, kind: 'contexts', data: { ...defaultContextPreset, name: 'Alternative context', connectionId: connection.id, minTail: 2, batchSize: 2, promotionGroup: 2, retainedPerLevel: 1 } });
  const promptId = await createCompactPrompt(page);
  const chat = await command('/api/chats', { title: 'Alternate memories', targetInputTokens: 500, memoryMode: 'target', connectionId: connection.id, promptId, characterId: null, personaId: null, contextPresetId: preset.id });
  const state = () => page.request.get(`/api/chats/${chat.id}`).then(response => response.json() as Promise<ChatSnapshot>);
  const prepare = async (replacedId?: string) => {
    const { jobId } = await command(`/api/chats/${chat.id}/context/prepare`, { revision: (await state()).revision, requestId: crypto.randomUUID(), mode: 'prepare' });
    const path = `/api/context/jobs/${jobId}`;
    const progress = (): Promise<ContextJobProgress> => page.request.get(`${path}/progress`).then(response => response.json());
    if (replacedId) {
      await expect.poll(async () => (await progress()).deletionReviewToken).toBeTruthy();
      const review: PreparationDeletionPreview = await page.request.get(`${path}/deletion`).then(response => response.json());
      expect(review.deletedIds).toContain(replacedId);
      await command(`${path}/deletion`, { token: review.token });
    }
    await expect.poll(async () => (await progress()).status).toBe('succeeded');
  };
  const target = async (value: number) => command(`/api/chats/${chat.id}/selections`, { revision: (await state()).revision, settings: { title: 'Alternate memories', targetInputTokens: value, connectionId: connection.id, promptId, characterId: null, personaId: null, contextPresetId: preset.id } }, 'PUT');
  await command(`/api/__test/transcripts/${chat.id}`, { revision: (await state()).revision, turns: Array.from({ length: 12 }, (_, i) => ({ user: `Turn ${i}. Mira gives Leon the key. ${'Rain on the roof. '.repeat(10)}`, assistant: 'Leon keeps the key. ' + 'The room is quiet. '.repeat(10), complete: true })) }, 'PUT');
  await prepare();
  const old = (await state()).context.summaries.find(node => node.level === 1)!;
  await target(50_000); await prepare();
  expect((await state()).context.selected).toEqual([]);
  await command(`/api/chats/${chat.id}/turns/${(await state()).turns[0].id}/user`, { revision: (await state()).revision, text: 'Mira kept the key.' }, 'PATCH');
  await target(500); await prepare(old.id);
  expect((await state()).context.summaries.some(node => node.id === old.id)).toBe(false);
  // Current preparation removes the reviewed alternative. Seed the legacy
  // layout separately so the inspector still exercises overlapping identities.
  browserApp.store.sqlite.prepare('INSERT INTO summaries (id, revision, chat_id, data) VALUES (?, ?, ?, ?)')
    .run(old.id, old.revision, chat.id, JSON.stringify(old));
  const alternative = (await state()).context.summaries.find(node => node.id !== old.id && node.level === old.level && node.turns.map(source => source.turnId).join() === old.turns.map(source => source.turnId).join())!;
  expect(alternative).toBeTruthy();
  await page.reload();
  await navigateWorkspace(page, 'Libraries');
  await page.getByRole('button', { name: 'Chats', exact: true }).click();
  await page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Alternate memories', exact: true }) }).click();
  await navigateWorkspace(page, 'Story');
  let countRequests = 0;
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/token-count')) countRequests++;
  });
  await openChatTool(page, 'Inspect memory');
  await expect(page.getByRole('region', { name: 'Summary layers' })).toBeVisible();
  // The first current summary is read by default on desktop. Alternatives load on selection.
  await expect.poll(() => countRequests).toBe(1);
  const oldBox = page.locator(`.summary-span[data-summary-id="${old.id}"]`);
  const newBox = page.locator(`.summary-span[data-summary-id="${alternative.id}"]`);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await oldBox.scrollIntoViewIfNeeded();
    const before = await oldBox.boundingBox(), after = await newBox.boundingBox();
    expect(before).not.toBeNull(); expect(after).not.toBeNull();
    expect(Math.abs(before!.y - after!.y)).toBeGreaterThanOrEqual(before!.height);
    await oldBox.focus(); await oldBox.press('Enter');
    const dependencies = page.locator('.summary-inspection').getByText('Source turns and dependencies', { exact: true });
    await openMemorySection(page, 'Source turns and dependencies');
    await openMemorySection(page, 'Technical details');
    await expect(page.locator('.summary-inspection pre')).toContainText(old.id);
    await expect(page.locator('.summary-inspection')).toContainText(`${countText(old.text).toLocaleString()} estimated text tokens`);
    await expect(page.locator('.summary-inspection')).toContainText('Stale');
    await expect(oldBox).toHaveAttribute('aria-pressed', 'true');
    await expect(newBox).toHaveAttribute('aria-pressed', 'false');
    await newBox.click();
    await openMemorySection(page, 'Source turns and dependencies');
    await openMemorySection(page, 'Technical details');
    await expect(page.locator('.summary-inspection pre')).toContainText(alternative.id);
    await expect(page.locator('.summary-inspection')).toContainText('Fresh');
    await expect(oldBox).toHaveAttribute('aria-pressed', 'false');
    await expect(newBox).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await dependencies.click();
    await page.locator('.memory-chart').screenshot({ path: `test-results/alternatives-${width}.png` });
  }
  await oldBox.click();
  await page.getByRole('button', { name: 'Edit summary', exact: true }).click();
  const correction = 'Author correction: Mira has a duplicate key.\n' + 'Long saved memory.\n'.repeat(150);
  await page.getByLabel('Summary text', { exact: true }).fill(correction);
  await page.getByRole('button', { name: 'Save summary edit', exact: true }).click();
  const editedBox = page.locator(`.summary-span[data-summary-id="${old.id}"][aria-label$="revision 1"]`);
  await editedBox.click();
  const inspector = page.locator('.summary-inspection');
  await expect(inspector).toContainText(`${countText(correction.trim()).toLocaleString()} estimated text tokens`);
  await expect(page.getByTestId('summary-authority')).toContainText('Retained for inspection.');
  const repair = page.getByRole('button', { name: 'Repair summaries', exact: true });
  await expect(repair).toBeEnabled();
  const countsBeforeRevisiting = countRequests;
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const selector = page.getByRole('combobox', { name: 'Summary version', exact: true });
    const text = page.getByRole('region', { name: 'Summary text', exact: true });
    await selector.scrollIntoViewIfNeeded();
    const bounds = await text.boundingBox();
    expect(await text.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
    await selector.focus();
    const top = await selector.evaluate(element => element.getBoundingClientRect().top);
    await selector.press('ArrowDown');
    await selector.press('ArrowDown');
    await selector.press('Enter');
    await expect(text).toHaveText(old.text);
    await expect(inspector).toContainText(`${countText(old.text).toLocaleString()} estimated text tokens`);
    await expect(selector).toBeFocused();
    expect(Math.abs((await selector.boundingBox())!.y - top)).toBeLessThan(2);
    expect((await text.boundingBox())!.height).toBe(bounds!.height);
    await expect(page.getByRole('button', { name: 'Edit summary', exact: true })).toHaveCount(0);
    await selector.press('ArrowUp');
    await selector.press('ArrowUp');
    await selector.press('Enter');
    await expect(text).toHaveText(correction.trim());
    await expect(inspector).toContainText(`${countText(correction.trim()).toLocaleString()} estimated text tokens`);
    expect((await text.boundingBox())!.height).toBe(bounds!.height);
    await text.screenshot({ path: `test-results/summary-text-${width}.png` });
  }
  expect(countRequests).toBe(countsBeforeRevisiting);

  // Reload to exercise a failed historical count without an already saved client result.
  await page.reload();
  await openChatTool(page, 'Inspect memory');
  await editedBox.click();
  await page.route(`**/api/chats/${chat.id}/context/summaries/${old.id}/versions/${old.revision}/token-count`,
    route => route.abort(), { times: 1 });
  await inspector.getByRole('combobox', { name: 'Summary version', exact: true }).click();
  await page.getByRole('option', { name: /historical/ }).click();
  await expect(inspector.getByRole('region', { name: 'Summary text' })).toHaveText(old.text);
  await expect(inspector.getByRole('alert')).toBeVisible();
  await expect(inspector.getByText(/estimated text tokens/)).toHaveCount(0);
  await inspector.getByRole('button', { name: 'Retry loading', exact: true }).click();
  await expect(inspector).toContainText(`${countText(old.text).toLocaleString()} estimated text tokens`);
  expect((await state()).context.summaries.find(node => node.id === old.id && node.revision === 1)?.turns).toEqual(old.turns);

  const beforeRepair = await state();
  await repair.click();
  const review = page.getByRole('dialog', { name: 'Review the proposed replacement' });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(review.getByText(/^This summary is retained\./)).toBeVisible();
    expect(await review.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await review.screenshot({ animations: 'disabled', path: testInfo.outputPath(`dark-retained-repair-${width}.png`) });
  }
  await review.getByRole('button', { name: 'Approve & Finish', exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect(repair).toHaveCount(0);
  const afterRepair = await state();
  expect(afterRepair.context.selected).toEqual(beforeRepair.context.selected);
  expect(afterRepair.context.archivedTurnIds).toEqual(beforeRepair.context.archivedTurnIds);
  expect(afterRepair.context.summaries.find(node => node.id === old.id && node.revision === 2)).toMatchObject({ approved: true, basedOn: { id: old.id, revision: 1 } });
  expect(afterRepair.context.summaries).toEqual(expect.arrayContaining(beforeRepair.context.summaries));
});
