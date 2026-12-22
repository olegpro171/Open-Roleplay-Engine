import { devices, expect, test, type Page } from '@playwright/test';
import { dismissWarning } from './warning-dialog';
import { authorNoteStatusSchema } from '../../src/shared/author-note';
import type { RequestPreview, ChatSnapshot } from '../../src/shared/contracts';
import type { StorySnapshot } from '../../src/shared/transcript';
import { defaultContextPreset } from '../../src/shared/context';
import { themeSchema } from '../../src/shared/appearance';

const headers = { Origin: 'http://127.0.0.1:4173' };
async function setup(page: Page) {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  await page.request.post('/__test/mode', { data: { mode: 'normal' } });
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  const library = await page.request.get('/api/library').then(response => response.json());
  const connection = await page.request.post('/api/library', { headers, data: { revision: library.revision, kind: 'connections', data: {
    name: `Note ${test.info().testId}`, endpoint, model: 'synthetic-roleplay', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {},
  } } });
  expect(connection.ok()).toBe(true);
  const connectionId = (await connection.json()).id;
  const response = await page.request.post('/api/chats', { headers, data: {
    title: `Note ${test.info().testId}`, connectionId, promptId: 'default', characterId: null, personaId: null, contextPresetId: null, targetInputTokens: 20_000,
  } });
  expect(response.ok()).toBe(true);
  const id: string = (await response.json()).id;
  await page.evaluate(id => localStorage.setItem('roleplay-chat', id), id);
  await page.reload();
  await expect(page.getByLabel('Your next turn')).toBeVisible();
  return id;
}
async function state(page: Page, id: string): Promise<ChatSnapshot> { return page.request.get(`/api/chats/${id}`).then(response => response.json()); }
async function guidanceStatus(page: Page, id: string) {
  const story: StorySnapshot = await page.request.get(`/api/chats/${id}/story`).then(response => response.json());
  return story.guidance?.status;
}
async function note(page: Page, id: string) { return authorNoteStatusSchema.parse(await page.request.get(`/api/chats/${id}/author-note`).then(response => response.json())); }
async function openNote(page: Page) {
  await expect(page.locator('#turn-input')).toBeVisible();
  const details = page.getByRole('button', { name: /Chat details$/ });
  if (await details.isVisible() && await details.getAttribute('aria-expanded') === 'false') await details.click();
  await page.getByRole('button', { name: 'Guidance', exact: true }).click();
  return page.getByRole('dialog', { name: 'Guidance', exact: true });
}
async function setAutomaticGuidance(page: Page, id: string, enabled: boolean) {
  const dialog = await openNote(page);
  await dialog.getByRole('checkbox', { name: 'Enable automatic guidance' }).setChecked(enabled);
  await expect.poll(async () => (await note(page, id)).settings.automaticGuidanceEnabled).toBe(enabled);
  await dialog.getByRole('button', { name: 'Close Guidance' }).click();
  const details = page.getByRole('button', { name: /Chat details$/ });
  if (await details.isVisible() && await details.getAttribute('aria-expanded') === 'true') await details.click();
}

test('updates the live token estimates for both Guidance fields on WebKit', async ({ playwright, baseURL }) => {
  const browser = await playwright.webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], baseURL, locale: 'en-US' });
    const id = await setup(page);
    const dialog = await openNote(page);
    await dialog.getByRole('checkbox', { name: 'Enable automatic guidance' }).check();
    const handwritten = dialog.getByRole('textbox', { name: 'Author’s note' });
    const automatic = dialog.getByRole('textbox', { name: 'Automatic guidance' });
    const prompt = 'Let the character trust the player.';
    const guidance = 'Пиши от первого лица.';

    await handwritten.fill(prompt);
    await automatic.fill(guidance);
    await expect(handwritten).toHaveAccessibleDescription('≈ 7 tok.');
    await expect(automatic).toHaveAccessibleDescription('≈ 6 tok.');
    await expect.poll(async () => (await note(page, id)).settings).toMatchObject({ prompt, guidance });

    await automatic.fill('Use present tense.\n\n![Map](/picture.png)');
    await expect(automatic).toHaveAccessibleDescription('≈ 4 tok.');
    await expect(handwritten).toHaveAccessibleDescription('≈ 7 tok.');
  } finally { await browser.close(); }
});

for (const width of [1280, 390]) test(`autosaves the per-chat note and sends it at history depth at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  const id = await setup(page);
  const composer = page.getByLabel('Your next turn');
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await composer.fill('Continue the scene.');
  const dialog = await openNote(page);
  await expect(dialog.getByLabel('Depth', { exact: true })).toHaveValue('0');
  const role = dialog.getByRole('combobox', { name: 'Role', exact: true });
  await expect(role).toHaveText('system');
  await role.click();
  await expect(dialog.getByRole('listbox', { name: 'Role', exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('author-note-role-menu.png') });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(role).toHaveAttribute('aria-expanded', 'false');
  await role.press('ArrowDown');
  await role.press('ArrowDown');
  await role.press('Enter');
  await expect.poll(async () => (await note(page, id)).settings.role).toBe('user');
  await dialog.getByLabel('Author’s note').fill('Let {{char}} trust {{user}}.');
  await expect(dialog.getByLabel('Author’s note')).toHaveAccessibleDescription('≈ 9 tok.');
  await dialog.getByLabel('Depth', { exact: true }).fill('1');
  await role.click();
  await dialog.getByRole('option', { name: 'assistant', exact: true }).click();
  await expect(role).toHaveText('assistant');
  await expect.poll(async () => (await note(page, id)).settings).toEqual({ prompt: 'Let {{char}} trust {{user}}.', depth: 1, role: 'assistant' });
  await page.screenshot({ path: testInfo.outputPath('author-note.png') });
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Close Guidance' }).click();
  // Phone Chat details can remain open after dismissing its modal.
  const details = page.getByRole('button', { name: /Chat details$/ });
  if (await details.isVisible() && await details.getAttribute('aria-expanded') === 'true') await details.click();
  await expect(send).toBeEnabled();
  const current = await state(page, id);
  const previewResponse = await page.request.post(`/api/chats/${id}/preview`, { headers, data: { revision: current.revision, text: 'Continue the scene.' } });
  expect(previewResponse.ok()).toBe(true);
  const preview: RequestPreview = await previewResponse.json();
  const inputIndex = preview.body.messages.findIndex(message => message.role === 'user' && message.content === 'Continue the scene.');
  expect(inputIndex).toBeGreaterThan(0);
  expect(preview.body.messages.slice(inputIndex - 1, inputIndex + 1)).toEqual([{ role: 'assistant', content: 'Let Character trust You.' }, { role: 'user', content: 'Continue the scene.' }]);
  await page.request.post('/__test/mode', { data: { mode: 'hold' } });
  try {
    await send.click();
    await expect.poll(async () => (await state(page, id)).generations[0]?.status).toBe('running');
    const locked = await openNote(page);
    await expect(locked.getByLabel('Author’s note')).toBeDisabled();
    await expect(locked.getByLabel('Depth', { exact: true })).toBeDisabled();
    await expect(locked.getByLabel('Role', { exact: true })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(locked).not.toBeVisible();
  } finally {
    await page.request.post('/__test/finish');
    await page.request.post('/__test/mode', { data: { mode: 'normal' } });
  }
  await expect.poll(async () => (await state(page, id)).generations[0]?.status).toBe('succeeded');
  expect((await state(page, id)).generations[0].request?.body).toEqual(preview.body);
  await page.reload();
  const reopened = await openNote(page);
  await expect(reopened.getByLabel('Author’s note')).toHaveValue('Let {{char}} trust {{user}}.');
  await reopened.getByLabel('Author’s note').fill('');
  await expect.poll(async () => (await note(page, id)).settings).toEqual({ prompt: '', depth: 1, role: 'assistant' });
  await page.mouse.click(3, 3);
  await expect(reopened).not.toBeVisible();
});

test('retains failed edits across dismissal/reload and releases Send after retry or a reconciled acknowledgement', async ({ page }) => {
  const id = await setup(page);
  const path = `**/api/chats/${id}/author-note`;
  await page.getByLabel('Your next turn').fill('Keep my draft.');
  await page.route(path, route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 500, json: { message: 'Synthetic note save failure.' } }) : route.continue());
  const dialog = await openNote(page);
  await dialog.getByLabel('Author’s note').fill('Recover this note.');
  await expect(dialog.getByRole('alert')).toContainText('Synthetic note save failure.');
  await dialog.getByRole('button', { name: 'Close Guidance' }).click();
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeDisabled();
  const notice = page.getByRole('alert').filter({ hasText: 'Retry saving before sending.' });
  await notice.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(notice).toHaveCount(0);
  await expect(send).toBeDisabled();
  await expect(page.getByLabel('Your next turn')).toHaveValue('Keep my draft.');
  const fromSidebar = await openNote(page);
  await expect(fromSidebar.getByLabel('Author’s note')).toHaveValue('Recover this note.');
  await expect(fromSidebar.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
  await fromSidebar.getByRole('button', { name: 'Close Guidance' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Composer actions' })).toHaveAccessibleDescription('Show composer notices');
  await expect(notice).toHaveCount(0);
  await expect(send).toBeDisabled();
  const restored = await openNote(page);
  await expect(restored.getByRole('alert')).toContainText('Synthetic note save failure.');
  await expect(restored.getByLabel('Author’s note')).toHaveValue('Recover this note.');
  await page.unroute(path);
  await restored.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect.poll(async () => (await note(page, id)).settings.prompt).toBe('Recover this note.');
  await restored.getByRole('button', { name: 'Close Guidance' }).click();
  await expect(send).toBeEnabled();

  // The server commits but the acknowledgement is lost. Retry must recognize the saved value.
  // Hold the observer offline so an SSE refresh cannot acknowledge this write first.
  await page.route('**/api/events', route => route.abort());
  await page.reload();
  await expect(page.getByLabel('Your next turn')).toBeVisible();
  let puts = 0;
  await page.route(path, async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    puts++;
    await route.fetch();
    await route.abort('failed');
  });
  const uncertain = await openNote(page);
  await uncertain.getByLabel('Author’s note').fill('Already committed.');
  await expect(uncertain.getByRole('alert')).toBeVisible();
  await uncertain.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(uncertain.getByRole('alert')).not.toBeVisible();
  await uncertain.getByRole('button', { name: 'Close Guidance' }).click();
  await expect(send).toBeEnabled();
  expect(puts).toBe(1);
});

test('a stalled save becomes retryable and cannot leave Send permanently locked', async ({ page }, testInfo) => {
  const id = await setup(page);
  await page.clock.install();
  const path = `**/api/chats/${id}/author-note`;
  await page.getByLabel('Your next turn').fill('Wait for the note.');
  await page.route(path, route => route.request().method() === 'PUT' ? undefined : route.continue());
  const dialog = await openNote(page);
  await dialog.getByLabel('Author’s note').fill('Stalled note.');
  await page.clock.runFor(1100);
  await expect(dialog.getByRole('status').filter({ hasText: 'taking longer' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close Guidance' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.runFor(1100);
  const slow = page.getByRole('status').filter({ hasText: 'taking longer' });
  await slow.screenshot({ path: testInfo.outputPath('slow-note-save.png') });
  await slow.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(slow).toHaveCount(0);
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeDisabled();
  const more = page.getByRole('button', { name: 'Composer actions', exact: true });
  await expect(more).toBeDisabled();
  await expect(more).not.toHaveAccessibleDescription('Show composer notices');
  await page.clock.runFor(15000);
  const failed = page.getByRole('alert').filter({ hasText: 'The ORE server did not respond in time.' });
  const retry = failed.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeEnabled();
  await failed.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(more).toHaveAccessibleDescription('Show composer notices');
  await more.click();
  await page.getByRole('menuitem', { name: 'Show composer notices', exact: true }).click();
  await page.unroute(path);
  await retry.click();
  await expect.poll(async () => (await note(page, id)).settings.prompt).toBe('Stalled note.');
  await expect(send).toBeEnabled();
});

test('keeps an unresolved save with its chat while another chat remains usable', async ({ page }) => {
  const id = await setup(page);
  const original = await state(page, id);
  const otherResponse = await page.request.post('/api/chats', { headers, data: {
    title: 'Independent note chat', connectionId: original.settings.connectionId, promptId: 'default',
    characterId: null, personaId: null, contextPresetId: null, targetInputTokens: 20_000,
  } });
  expect(otherResponse.ok()).toBe(true);
  const otherId: string = (await otherResponse.json()).id;
  await setAutomaticGuidance(page, id, true);
  const path = `**/api/chats/${id}/author-note`;
  await page.route(path, route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 500, json: { message: 'First chat save failed.' } }) : route.continue());
  const dialog = await openNote(page);
  await dialog.getByLabel('Author’s note').fill('Only the first chat.');
  await expect(dialog.getByRole('alert')).toContainText('First chat save failed.');
  await dialog.getByRole('button', { name: 'Close Guidance' }).click();
  await page.getByRole('button', { name: 'Libraries', exact: true }).click();
  await page.getByRole('button', { name: 'Independent note chat', exact: true }).click();
  await page.getByLabel('Your next turn').fill('Second chat can send.');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  const independent = await openNote(page);
  await expect(independent.getByRole('checkbox', { name: 'Enable automatic guidance' })).not.toBeChecked();
  await expect(independent.getByLabel('Author’s note')).toHaveValue('');
  await independent.getByLabel('Author’s note').fill('Only the second chat.');
  await expect.poll(async () => (await note(page, otherId)).settings.prompt).toBe('Only the second chat.');
  await independent.getByRole('button', { name: 'Close Guidance' }).click();
  await page.getByRole('button', { name: 'Libraries', exact: true }).click();
  await page.getByRole('button', { name: original.settings.title, exact: true }).click();
  const recovered = await openNote(page);
  await expect(recovered.getByRole('checkbox', { name: 'Enable automatic guidance' })).toBeChecked();
  await expect(recovered.getByLabel('Author’s note')).toHaveValue('Only the first chat.');
  await page.unroute(path);
  await recovered.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect.poll(async () => (await note(page, id)).settings.prompt).toBe('Only the first chat.');
  expect((await note(page, otherId)).settings.prompt).toBe('Only the second chat.');
});

test('a note acknowledgement releases a superseded transcript load and keeps response refreshes working', async ({ page }) => {
  const id = await setup(page);
  const imported = await page.request.put(`/api/__test/transcripts/${id}`, { headers, data: { revision: (await state(page, id)).revision,
    turns: Array.from({ length: 80 }, (_, index) => ({ user: `Input ${index + 1}`, assistant: `Reply ${index + 1}`, complete: true })),
  } });
  expect(imported.ok()).toBe(true);
  await page.reload();
  await expect(page.locator('.turn')).toHaveCount(15);
  let requested = false;
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/chats/${id}/story?*`, async route => {
    if (new URL(route.request().url()).searchParams.get('shift') === '-40' && !requested) {
      const response = await route.fetch();
      requested = true;
      await gate;
      await route.fulfill({ response });
    } else await route.continue();
  });
  try {
    await page.getByRole('button', { name: 'Load older turns', exact: true }).evaluate(button => { if (button instanceof HTMLButtonElement) button.click(); });
    await expect.poll(() => requested).toBe(true);
    const dialog = await openNote(page);
    await dialog.getByLabel('Author’s note').fill('Keep refreshes working.');
    await expect.poll(async () => (await note(page, id)).settings.prompt).toBe('Keep refreshes working.');
    release();
    await dialog.getByRole('button', { name: 'Close Guidance' }).click();
    await expect(page.getByRole('button', { name: 'Load older turns', exact: true })).toBeEnabled();
    await page.getByLabel('Your next turn').fill('Respond after the note save.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(async () => (await state(page, id)).generations[0]?.status).toBe('succeeded');
    await expect(page.getByLabel('Your next turn')).toHaveValue('');
    await expect(page.locator('.turn').last()).toContainText('The lantern flickers.');
    await expect(page.getByLabel('Your next turn')).toBeEnabled();
  } finally { release(); }
});

test('an unresolved note never disables Stop for memory work started by another device', async ({ page }) => {
  const id = await setup(page);
  const library = await page.request.get('/api/library').then(response => response.json());
  const presetResponse = await page.request.post('/api/library', { headers, data: { revision: library.revision, kind: 'contexts',
    data: { ...defaultContextPreset, name: 'Note cancellation proof', minTail: 1, batchSize: 2, summaryTokens: 100 },
  } });
  expect(presetResponse.ok()).toBe(true);
  const contextPresetId: string = (await presetResponse.json()).id;
  const current = await state(page, id);
  const selection = await page.request.put(`/api/chats/${id}/selections`, { headers, data: { revision: current.revision, settings: {
    title: current.settings.title, connectionId: current.settings.connectionId, promptId: 'default', characterId: null, personaId: null,
    contextPresetId, targetInputTokens: 600, memoryMode: 'target',
  } } });
  expect(selection.ok()).toBe(true);
  const imported = await page.request.put(`/api/__test/transcripts/${id}`, { headers, data: { revision: (await state(page, id)).revision,
    turns: Array.from({ length: 6 }, (_, index) => ({ user: `Turn ${index + 1}. ` + 'Mira carries the silver key. '.repeat(20), assistant: 'Leon waits beside the old tower. '.repeat(20), complete: true })),
  } });
  expect(imported.ok()).toBe(true);
  await page.reload();
  await page.route(`**/api/chats/${id}/author-note`, route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 500, json: { message: 'Retained note failure.' } }) : route.continue());
  const dialog = await openNote(page);
  await dialog.getByLabel('Author’s note').fill('Save after the other device finishes.');
  await expect(dialog.getByRole('alert')).toContainText('Retained note failure.');
  await dialog.getByRole('button', { name: 'Close Guidance' }).click();
  await page.request.post('/__test/mode', { data: { mode: 'hold' } });
  let jobId: string | null = null;
  try {
    const started = await page.request.post(`/api/chats/${id}/context/prepare`, { headers, data: {
      revision: (await state(page, id)).revision, requestId: await page.evaluate(() => crypto.randomUUID()), mode: 'prepare',
    } });
    expect(started.ok()).toBe(true);
    jobId = (await started.json()).jobId;
    await expect.poll(async () => (await state(page, id)).context.jobs.some(job => job.status === 'running')).toBe(true);
    await page.getByRole('button', { name: 'Inspect memory', exact: true }).click();
    const stop = page.getByRole('button', { name: 'Stop preparation', exact: true });
    await expect(stop).toBeEnabled();
    await stop.click();
    await expect.poll(async () => (await state(page, id)).context.jobs.find(job => job.id === jobId)?.status).toBe('cancelled');
  } finally {
    if (jobId) await page.request.post(`/api/context/jobs/${jobId}/cancel`, { headers, data: {} });
    await page.request.post('/__test/mode', { data: { mode: 'normal' } });
  }
});

test('preserves a queued revert through reload after the earlier write loses its acknowledgement', async ({ page }) => {
  const id = await setup(page);
  await page.route('**/api/events', route => route.abort());
  await page.reload();
  await expect(page.getByLabel('Your next turn')).toBeVisible();
  await page.getByLabel('Your next turn').fill('Send with the cleared note.');
  const path = `**/api/chats/${id}/author-note`;
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(path, async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    await route.fetch();
    await gate;
    await route.abort('failed');
  });
  try {
    const dialog = await openNote(page);
    await dialog.getByLabel('Author’s note').fill('Temporary note.');
    await expect.poll(async () => (await note(page, id)).settings.prompt).toBe('Temporary note.');
    await dialog.getByLabel('Author’s note').fill('');
    release();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close Guidance' }).click();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
    await page.unroute(path);
    await page.reload();
    await expect.poll(async () => (await note(page, id)).settings.prompt).toBe('');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    const restored = await openNote(page);
    await expect(restored.getByLabel('Author’s note')).toHaveValue('');
  } finally { release(); }
});

test.describe('Automatic guidance', () => {
  let originalTheme: string | undefined;
  test.afterEach(async ({ page }) => {
    await page.request.post('/__test/mode', { data: { mode: 'normal' } });
    if (originalTheme !== undefined) {
      const current = await page.request.get('/api/application/appearance').then(response => response.json());
      expect((await page.request.put('/api/application/appearance', { headers,
        data: { revision: current.revision, settings: { ...current.settings, theme: originalTheme } },
      })).ok()).toBe(true);
      originalTheme = undefined;
    }
  });

  test('toggles guidance in the composer header for the current edit', async ({ page }, testInfo) => {
    const id = await setup(page);
    originalTheme = (await page.request.get('/api/application/appearance').then(response => response.json())).settings.theme;
    const seeded = await page.request.put(`/api/__test/transcripts/${id}`, { headers, data: {
      revision: (await state(page, id)).revision,
      turns: [{ user: 'I wait outside.', assistant: 'The door opens.', complete: true }],
    } });
    expect(seeded.ok()).toBe(true);
    await page.reload();
    const calls = async () => (await page.request.get('/__test/requests').then(response => response.json())).length as number;
    const baseline = await calls();
    const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
    const more = page.getByRole('button', { name: 'Composer actions', exact: true });
    const menu = page.getByRole('menu', { name: 'Composer actions', exact: true });
    const header = page.locator('.composer-edit-header');
    const title = header.getByText('Editing message', { exact: true });
    const skip = page.getByRole('button', { name: 'Skip this time', exact: true });
    const update = page.getByRole('button', { name: 'Update on save', exact: true });
    const onStatus = page.getByText('Guidance update on save', { exact: true });
    const skipStatus = page.getByText('Skipping guidance update', { exact: true });
    const editResponse = turn.getByRole('button', { name: 'Edit response', exact: true });
    const save = page.getByRole('button', { name: 'Save edit', exact: true });
    const cancel = page.getByRole('button', { name: 'Cancel edit', exact: true });
    const input = page.locator('#turn-input');
    const draft = 'A separate draft for the next turn.';
    await input.fill(draft);
    await expect(header).toHaveCount(0);
    await editResponse.click();
    await expect(header).toHaveText(/^Editing message\s*The door opens\.$/);
    await expect(skip.or(update)).toHaveCount(0);
    await header.screenshot({ path: testInfo.outputPath('guidance-off.png') });
    await cancel.click();
    await setAutomaticGuidance(page, id, true);
    const dialog = await openNote(page);
    await dialog.getByRole('textbox', { name: 'Automatic guidance', exact: true }).fill('Keep the scene quiet.');
    await expect.poll(async () => (await note(page, id)).settings.guidance).toBe('Keep the scene quiet.');
    await dialog.getByRole('button', { name: 'Close Guidance' }).click();
    await editResponse.click();
    await expect(onStatus).toBeVisible();
    await more.click();
    await expect(menu.getByRole('menuitem', { name: 'Impersonate' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Save without updating guidance' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await input.fill('The door opens slowly.');
    for (const theme of themeSchema.options) {
      const current = await page.request.get('/api/application/appearance').then(response => response.json());
      const saved = await page.request.put('/api/application/appearance', { headers, data: {
        revision: current.revision, settings: { ...current.settings, theme },
      } });
      expect(saved.ok()).toBe(true);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const width of [1280, 460, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(skip).toBeInViewport({ ratio: 1 });
        const [heading, status, link] = await Promise.all([title, onStatus, skip].map(label => label.evaluate(node => {
          const text = document.createRange();
          text.selectNodeContents(node);
          const { top, bottom } = text.getBoundingClientRect();
          return { top, bottom };
        })));
        const headerTop = await header.evaluate(node => node.getBoundingClientRect().top);
        expect(heading.top - headerTop).toBeLessThanOrEqual(4);
        expect(status.top - heading.bottom).toBeLessThanOrEqual(4);
        expect(link.top - status.bottom).toBeLessThanOrEqual(4);
        if (width === 1280) {
          const headingCenter = (heading.top + heading.bottom) / 2;
          expect((status.top + status.bottom) / 2).toBeCloseTo(headingCenter, 0);
          expect((link.top + link.bottom) / 2).toBeCloseTo(headingCenter, 0);
        }
        await skip.focus();
        await header.screenshot({ path: testInfo.outputPath(`guidance-on-${theme}-${width}.png`) });
        await skip.press('Enter');
        await expect(skipStatus).toBeVisible();
        await expect(update).toBeFocused();
        await expect(update).toBeInViewport({ ratio: 1 });
        await expect(cancel).toBeInViewport({ ratio: 1 });
        await expect(save).toBeInViewport({ ratio: 1 });
        expect(await header.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        await header.screenshot({ path: testInfo.outputPath(`guidance-skipped-${theme}-${width}.png`) });
        await update.press('Enter');
        await expect(onStatus).toBeVisible();
        await expect(input).toHaveValue('The door opens slowly.');
      }
    }

    const attempts: unknown[] = [];
    await page.route(`**/chats/${id}/turns/*/assistant`, route => {
      attempts.push(route.request().postDataJSON());
      return attempts.length === 1 ? route.fulfill({ status: 503, json: { message: 'Temporary save failure' } }) : route.continue();
    });
    await skip.click();
    await input.press('ControlOrMeta+Enter');
    await dismissWarning(page, 'Temporary save failure');
    await expect(input).toHaveValue('The door opens slowly.');
    await expect(skipStatus).toBeVisible();
    expect((await state(page, id)).turns[0].assistant.text).toBe('The door opens.');
    await save.click();
    await expect(turn).toContainText('The door opens slowly.');
    await expect(input).toHaveValue(draft);
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual(attempts[0]);

    await turn.getByRole('button', { name: 'Edit input', exact: true }).click();
    await expect(onStatus).toBeVisible();
    await input.fill('I wait by the door.');
    await skip.click();
    await save.click();
    await expect(turn).toContainText('I wait by the door.');
    await expect(input).toHaveValue(draft);
    expect(await calls()).toBe(baseline);
    expect(await guidanceStatus(page, id)).toBeUndefined();
    expect((await note(page, id)).settings).toMatchObject({ automaticGuidanceEnabled: true, guidance: 'Keep the scene quiet.' });

    await page.request.post('/__test/mode', { data: { mode: 'guidance-change' } });
    await editResponse.click();
    await skip.click();
    await cancel.click();
    await editResponse.click();
    await expect(onStatus).toBeVisible();
    await skip.click();
    await update.click();
    await input.fill('The door creaks open.');
    await save.click();
    await expect(page.getByText('Automatic guidance updated', { exact: true })).toBeVisible();
    expect(await calls()).toBe(baseline + 1);

    await page.setViewportSize({ width: 320, height: 844 });
    await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
    await page.reload();
    await page.getByRole('button', { name: 'Ред. ответ', exact: true }).click();
    const russianSkip = page.getByRole('button', { name: 'Пропустить сейчас', exact: true });
    await expect(russianSkip).toBeInViewport({ ratio: 1 });
    await russianSkip.click();
    await expect(page.getByRole('button', { name: 'Обновить при сохранении', exact: true })).toBeInViewport({ ratio: 1 });
    expect(await header.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await header.screenshot({ path: testInfo.outputPath('guidance-skipped-ru-320.png') });
  });

  for (const width of [1280,390]) test(`keeps version history stable during a delayed read at ${width}px`, async ({ page }) => {
    const id = await setup(page);
    await setAutomaticGuidance(page, id, true);
    const noteDialog = await openNote(page);
    const guide = noteDialog.getByRole('textbox', { name:'Automatic guidance' });
    await guide.fill('A quiet pause.');
    await expect.poll(async () => (await note(page,id)).settings.guidance).toBe('A quiet pause.');
    await page.setViewportSize({ width, height: 844 });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**/api/chats/${id}/guidance/versions`, async route => {
      await gate;
      await route.continue();
    });
    const trigger = noteDialog.getByRole('button', { name:'Version history' });
    await trigger.press('Enter');
    const picker = page.getByRole('dialog', { name:'Version history' });
    const close = picker.getByRole('button', { name:'Close version history' });
    const geometry = () => Promise.all([picker.boundingBox(), close.boundingBox(), picker.locator('footer').boundingBox()]);
    await expect(picker.getByRole('status')).toBeVisible();
    const initial = await geometry();
    release();
    await expect(picker.locator('.comparison-editors')).toContainText('A quiet pause.');
    expect(await geometry()).toEqual(initial);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(guide).toHaveValue('A quiet pause.');
  });


  test('learns on ordinary edit saves when enabled, opens the diff, and pauses using the saved guide when disabled', async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const id = await setup(page);
    originalTheme = (await page.request.get('/api/application/appearance').then(response => response.json())).settings.theme;
    async function setTheme(theme: typeof themeSchema.options[number]) {
      const current = await page.request.get('/api/application/appearance').then(response => response.json());
      const saved = await page.request.put('/api/application/appearance', { headers, data: {
        revision: current.revision, settings: { ...current.settings, theme },
      } });
      expect(saved.ok()).toBe(true);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    }
    const title = 'Use shorter sentences.';
    const requests = () => page.request.get('/__test/requests').then(response => response.json()) as Promise<{ body: { messages: {role:string;content:string}[] } }[]>;
    const imported = await page.request.put(`/api/__test/transcripts/${id}`, { headers, data: { revision:(await state(page,id)).revision, turns:[
      {user:'First input',assistant:'First answer',complete:true},{user:'Later unrelated scene',assistant:'Later answer',complete:true},
    ] } });
    expect(imported.ok()).toBe(true);
    await page.reload();
    const dialog = await openNote(page);
    const enabled = dialog.getByRole('checkbox', { name: 'Enable automatic guidance' });
    const automatic = dialog.getByRole('region', { name: 'Automatic guidance', exact: true });
    const collapsedGuidance = /^Automatic guidance\s*Enable automatic guidance$/;
    await expect(enabled).not.toBeChecked();
    await expect(automatic).toHaveText(collapsedGuidance);
    await expect(automatic.getByRole('textbox')).toHaveCount(0);
    await automatic.screenshot({ path: testInfo.outputPath('guidance-disabled-desktop.png') });
    await dialog.getByLabel('Author’s note').fill('Handwritten secret.');
    await expect.poll(async () => (await note(page,id)).settings.prompt).toBe('Handwritten secret.');
    await dialog.getByRole('button',{name:'Close Guidance'}).click();
    const first = page.locator('.turn').first();
    const edit = first.getByRole('button',{ name:'Edit response',exact:true });
    await edit.click();
    const input = page.locator('#turn-input');
    await input.fill('Ordinary saved variant.');
    const baseline = (await requests()).length;
    await page.getByRole('button',{ name:'Save edit',exact:true }).click();
    await expect(first).toContainText('Ordinary saved variant.');
    expect(await requests()).toHaveLength(baseline);
    await setAutomaticGuidance(page, id, true);
    expect(await requests()).toHaveLength(baseline);
    await page.reload();
    await openNote(page);
    await expect(automatic.getByRole('button', { name: 'Version history' })).toHaveAttribute('aria-expanded', 'false');
    for (const width of [1280,390]) {
      await page.setViewportSize({width,height:844});
      for (const theme of themeSchema.options) {
        await setTheme(theme);
        await expect(enabled).toBeChecked();
        await automatic.scrollIntoViewIfNeeded();
        await expect(automatic).toBeInViewport({ ratio: 1 });
        await dialog.screenshot({path:testInfo.outputPath(`guidance-setting-${theme}-${width}.png`)});
      }
    }
    await dialog.getByRole('button',{name:'Close Guidance'}).click();
    await edit.click(); await input.fill('Short answer.');
    const saveEdit = page.getByRole('button',{ name:'Save edit', exact:true });
    await page.request.post('/__test/mode',{data:{mode:'guidance-change'}});
    await saveEdit.click();
    await expect(page.getByText('Automatic guidance updated',{exact:true})).toBeVisible();
    expect(await requests()).toHaveLength(baseline+1);
    const utility = (await requests()).at(-1)!.body.messages;
    expect(utility).toHaveLength(2);
    expect(JSON.parse(utility[1].content)).toEqual({before:'Ordinary saved variant.',after:'Short answer.',guide:''});
    expect(JSON.stringify(utility)).not.toContain('Handwritten secret.');
    await page.getByRole('button',{name:'View change'}).click();
    const history = page.getByRole('dialog', { name: 'Version history', exact: true });
    const closeHistory = history.getByRole('button', { name: 'Close version history' });
    const versionOne = history.getByRole('button', { name: /From edit to turn 1/ });
    await expect(history.getByRole('heading',{name:'Selected version #1'})).toBeInViewport();
    await expect(versionOne).toHaveAttribute('aria-pressed', 'true');
    await expect(history.getByText('Version #1 is current')).toBeVisible();
    await expect(history.getByRole('button', { name: /Restore version/ })).toHaveCount(0);
    const updated = history.getByRole('button', { name: /^Updated less than a minute ago$/ });
    await updated.click();
    await expect(history.locator(':popover-open')).toHaveText((await updated.getAttribute('title'))!);
    await updated.click();
    await closeHistory.click();
    const guide = dialog.getByRole('textbox',{name:'Automatic guidance',exact:true});
    await expect(guide).toHaveValue(title);
    await expect(guide).toHaveAccessibleDescription('≈ 4 tok.');
    const historyReads: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.includes('/guidance/versions')) historyReads.push(path);
    });
    const historyToggle = automatic.getByRole('button', { name:'Version history' });
    await historyToggle.press('Enter');
    await expect(history.getByRole('heading', { name: 'Selected version #1' })).toBeVisible();
    expect(historyReads).toEqual([]);
    await history.getByRole('button',{name:/Initial empty guide/}).click();
    await expect(history.getByRole('heading', { name: 'Selected version #0' })).toBeVisible();
    // The initial version is always empty and has no predecessor to request.
    expect(historyReads).toEqual([]);
    const restoreEmpty = history.getByRole('button',{name:'Restore version #0'});
    const confirm = history.getByRole('button',{name:'Restore',exact:true});
    await restoreEmpty.click();
    await history.getByRole('button',{name:'Cancel'}).click();
    await expect(restoreEmpty).toBeFocused();
    expect((await note(page,id)).settings.guidance).toBe(title);
    await restoreEmpty.click();
    await confirm.click();
    await expect(history.getByText('Version #2 is current')).toBeVisible();
    await closeHistory.click();
    await expect(guide).toHaveValue('');
    await expect(guide).toHaveAccessibleDescription('≈ 0 tok.');
    await historyToggle.click();
    await versionOne.click();
    await expect(versionOne).toHaveAttribute('aria-pressed', 'true');
    await expect(history.getByRole('button',{name:/Restored version 0/})).toHaveAttribute('aria-pressed', 'false');
    await expect(history.locator('.comparison-editors')).toContainText(title);
    const restore = history.getByRole('button', { name: 'Restore version #1', exact: true });
    for (const width of [1584,1280,593,592,390,320]) {
      await page.setViewportSize({ width, height: width === 1584 ? 1168 : 844 });
      for (const theme of themeSchema.options) {
        await setTheme(theme);
        await expect(restore).toBeInViewport({ ratio: 1 });
        if (width === 1584) {
          const panes = history.locator('.cm-mergeViewEditor');
          await expect(panes).toHaveCount(2);
          for (const pane of await panes.all()) expect((await pane.boundingBox())!.width).toBeGreaterThan(450);
        }
        const legend = (await history.locator('.comparison-legend').boundingBox())!;
        expect((await restore.boundingBox())!.y - (legend.y + legend.height)).toBeGreaterThanOrEqual(8);
        expect(await history.evaluate(el => [el,...el.querySelectorAll('.guide-body,.guidance-versions,.guide-footer')]
          .every(node => node.scrollWidth <= node.clientWidth))).toBe(true);
        await history.screenshot({path:testInfo.outputPath(`history-${theme}-${width}.png`)});
      }
    }
    await page.setViewportSize({ width:390, height:844 });
    await restore.click();
    await expect(history.getByText('Create a new version from #1?')).toBeVisible();
    await confirm.click();
    await expect(history.getByText('Version #3 is current')).toBeVisible();
    await closeHistory.click();
    await expect(guide).toHaveValue(title);
    await enabled.uncheck();
    await expect(automatic).toHaveText(collapsedGuidance);
    await expect(guide).toHaveCount(0);
    await expect(dialog.getByLabel('Author’s note')).toHaveValue('Handwritten secret.');
    await expect.poll(async () => (await note(page, id)).settings).toMatchObject({ automaticGuidanceEnabled: false, guidance: title });
    await expect(page.getByRole('button', { name: 'View change', includeHidden: true })).toHaveCount(0);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of themeSchema.options) {
        await setTheme(theme);
        await expect(enabled).toBeInViewport({ ratio: 1 });
        await automatic.screenshot({ path: testInfo.outputPath(`guidance-disabled-${theme}-${width}.png`) });
      }
    }
    await enabled.check();
    await expect(guide).toHaveValue(title);
    await historyToggle.click();
    await expect(versionOne).toBeVisible();
    await closeHistory.click();
    await expect.poll(async () => (await note(page, id)).settings.automaticGuidanceEnabled).toBe(true);
    await dialog.getByRole('button',{name:'Close Guidance'}).click();
    const editInput = first.getByRole('button', { name: 'Edit input', exact: true });
    await editInput.click();
    await input.fill('A new player message.');
    await page.request.post('/__test/mode',{data:{mode:'guidance-unchanged'}});
    await input.press('ControlOrMeta+Enter');
    await expect.poll(() => guidanceStatus(page, id)).toBe('unchanged');
    await expect(first).toContainText('A new player message.');
    await expect(editInput).toBeEnabled();
    await expect(page.locator('.composer-notices')).toBeEmpty();
    expect((await note(page, id)).settings.guidance).toBe(title);
    expect(await requests()).toHaveLength(baseline+2);
    const inputUtility = (await requests()).at(-1)!.body.messages;
    expect(inputUtility[0].content).toContain('player message');
    expect(JSON.parse(inputUtility[1].content)).toEqual({ before: 'First input', after: 'A new player message.', guide: title });
    await page.request.post('/__test/mode',{data:{mode:'normal'}});
    await input.fill('What now?'); await page.getByRole('button',{name:'Send',exact:true}).click();
    await expect.poll(async () => (await state(page,id)).generations[0]?.status).toBe('succeeded');
    const sent = (await requests()).at(-1)!.body.messages;
    const index = sent.findIndex(part => part.content.includes(title));
    expect(index).toBeGreaterThanOrEqual(0);
    expect(sent[index+1].content).toBe('Handwritten secret.');
    await edit.click(); await input.fill('Saved with guidance paused.');
    await setAutomaticGuidance(page, id, false);
    const pausedHeader = page.locator('.composer-edit-header');
    await expect(pausedHeader).toHaveText(/^Editing message\s*Short answer\.$/);
    await pausedHeader.screenshot({ path: testInfo.outputPath('guidance-off-phone.png') });
    await expect(input).toHaveValue('Saved with guidance paused.');
    await saveEdit.click();
    await expect(first).toContainText('Saved with guidance paused.');
    expect(await requests()).toHaveLength(baseline+3);
    const paused = await note(page, id);
    expect(paused.settings.guidance).toBe(title);
    const preview = await page.request.post(`/api/chats/${id}/preview`, { headers, data: { revision: paused.revision, text: 'What next?' } });
    expect(preview.ok(), await preview.text()).toBe(true);
    const messages = (await preview.json()).body.messages as { content: string }[];
    expect(messages.some(message => message.content.includes(title))).toBe(false);
    expect(messages.some(message => message.content === 'Handwritten secret.')).toBe(true);

    await edit.click(); await input.fill('My unsaved wording.');
    const turnId = (await state(page, id)).turns[0].id;
    const competingEdit = await page.request.patch(`/api/chats/${id}/turns/${turnId}/assistant`, {
      headers, data: { revision: paused.revision, text: 'Wording saved by another device.' },
    });
    expect(competingEdit.ok(), await competingEdit.text()).toBe(true);
    await expect(first).toContainText('Wording saved by another device.');
    await setAutomaticGuidance(page, id, true);
    await saveEdit.click();
    await expect(page.getByRole('alert').filter({ hasText: 'This message changed' })).toBeVisible();
    await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
    await expect(input).toHaveValue('My unsaved wording.');
    expect((await state(page, id)).turns[0].assistant.text).toBe('Wording saved by another device.');
    expect(await requests()).toHaveLength(baseline+3);
  });

  test('recovers a manual guide session, records a clear, and reconciles a lost paid acknowledgement', async ({ page }) => {
    const id = await setup(page);
    const seeded = await page.request.put(`/api/__test/transcripts/${id}`, {headers,data:{ revision:(await state(page,id)).revision,
      turns:[{user:'The river',assistant:'The water glints.',complete:true}] }});
    expect(seeded.ok()).toBe(true);
    await page.reload();
    await setAutomaticGuidance(page, id, true);
    const dialog = await openNote(page), guide = dialog.getByRole('textbox',{name:'Automatic guidance',exact:true});
    await guide.fill('Short');
    await expect.poll(async () => (await note(page,id)).settings.guidance).toBe('Short');
    const path = `**/api/chats/${id}/author-note`;
    await page.route(path, route => route.request().method() === 'PUT'
      ? route.fulfill({ status:500,json:{ message:'Synthetic offline edit' } }) : route.continue());
    await guide.fill('Short sentences.');
    await expect(dialog.getByRole('alert')).toContainText('Synthetic offline edit');
    await page.unroute(path); await page.reload();
    await expect.poll(async () => (await note(page,id)).settings.guidance).toBe('Short sentences.');
    await openNote(page);
    const history = page.getByRole('dialog', { name: 'Version history' });
    const toggle = dialog.getByRole('button', { name:'Version history' });
    const closeHistory = history.getByRole('button', { name:'Close version history' });
    await toggle.click();
    await expect(history.getByRole('button',{name:/Manual edit/})).toHaveCount(1);
    await closeHistory.click();
    await dialog.getByRole('button',{name:'Clear guidance'}).click();
    await expect.poll(async () => (await note(page,id)).settings.guidance ?? '').toBe('');
    await toggle.click();
    await expect(history.getByRole('button',{name:/Manual edit/})).toHaveCount(2);
    await closeHistory.click();
    await dialog.getByRole('button',{name:'Close Guidance'}).click();
    const getCalls = () => page.request.get('/__test/requests').then(response => response.json());
    const count = (await getCalls()).length;
    await page.request.post('/__test/mode',{data:{mode:'guidance-unchanged'}});
    await page.getByRole('button',{name:'Edit response',exact:true}).click();
    await page.locator('#turn-input').fill('It glints.');
    const learn = page.getByRole('button',{name:'Save edit', exact:true});
    const edits: unknown[] = [];
    await page.route(`**/chats/${id}/turns/*/assistant`,async route => {
      edits.push(route.request().postDataJSON());
      if (edits.length === 1) {
        expect((await route.fetch()).ok()).toBe(true);
        await route.fulfill({status:503,json:{message:'Lost acknowledgement'}});
      } else await route.continue();
    });
    await learn.click();
    await dismissWarning(page, 'Lost acknowledgement');
    await expect.poll(() => guidanceStatus(page, id)).toBe('unchanged');
    await learn.click();
    await expect(learn).toHaveCount(0);
    expect(edits).toHaveLength(2); expect(edits[1]).toEqual(edits[0]);
    await expect(page.locator('.composer-notices')).toBeEmpty();
    await page.reload();
    await expect(page.getByRole('article', { name: 'Turn 1', exact: true })).toContainText('It glints.');
    await expect(page.locator('.composer-notices')).toBeEmpty();
    expect(await getCalls()).toHaveLength(count+1);
  });

  test('reconnects to one learning request and preserves the edit through cancel and a broken stream', async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    const id = await setup(page);
    const seeded = await page.request.put(`/api/__test/transcripts/${id}`, {headers,data:{ revision:(await state(page,id)).revision,
      turns:[{user:'On the river',assistant:'The boat rocks.',complete:true}] }});
    expect(seeded.ok()).toBe(true);
    await page.reload();
    await setAutomaticGuidance(page, id, true);
    const dialog = await openNote(page);
    await dialog.getByRole('textbox',{name:'Automatic guidance',exact:true}).fill('Keep the river quiet.');
    await expect.poll(async () => (await note(page,id)).settings.guidance).toBe('Keep the river quiet.');
    await dialog.getByRole('button',{name:'Close Guidance'}).click();
    const calls = async () => (await page.request.get('/__test/requests').then(response => response.json())).length as number;
    const baseline = await calls();
    const edit = page.getByRole('button',{name:'Edit response',exact:true});
    const learn = page.getByRole('button',{name:'Save edit', exact:true});
    await page.request.post('/__test/mode',{data:{mode:'hold'}});
    await edit.click(); await page.locator('#turn-input').fill('It rocks.'); await learn.click();
    await expect.poll(calls).toBe(baseline+1);
    await page.reload();
    const progress = page.getByRole('status').filter({ hasText: 'Updating Automatic guidance…' });
    const cancel = progress.getByRole('button', { name: 'Cancel', exact: true });
    await expect(progress).toBeVisible();
    await expect(edit).toBeDisabled();
    for (const theme of themeSchema.options) {
      const current = await page.request.get('/api/application/appearance').then(response => response.json());
      const saved = await page.request.put('/api/application/appearance', { headers, data: {
        revision: current.revision, settings: { ...current.settings, theme },
      } });
      expect(saved.ok()).toBe(true);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(cancel).toBeInViewport({ ratio: 1 });
        const bounds = await cancel.boundingBox();
        expect(bounds!.width).toBeGreaterThan(bounds!.height);
        expect(bounds!.height).toBeGreaterThanOrEqual(44);
        await progress.screenshot({ path: testInfo.outputPath(`guidance-progress-${theme}-${width}.png`) });
      }
    }
    await cancel.press('Enter');
    await expect.poll(() => guidanceStatus(page, id)).toBe('cancelled');
    await expect(edit).toBeEnabled();
    await expect(page.locator('.composer-notices')).toBeEmpty();
    await page.request.post('/__test/finish');
    expect((await state(page,id)).turns[0].assistant.text).toBe('It rocks.');
    expect(await calls()).toBe(baseline+1);
    await page.reload();
    await expect(page.getByRole('article', { name: 'Turn 1', exact: true })).toContainText('It rocks.');
    await expect(page.locator('.composer-notices')).toBeEmpty();
    await page.request.post('/__test/mode',{data:{mode:'broken'}});
    await edit.click(); await page.locator('#turn-input').fill('It drifts.'); await learn.click();
    await expect(page.getByRole('status').filter({ hasText: 'Message edit saved' })).toContainText('Automatic guidance could not be updated.');
    expect((await state(page,id)).turns[0].assistant.text).toBe('It drifts.');
    expect((await note(page,id)).settings.guidance).toBe('Keep the river quiet.');
    expect(await calls()).toBe(baseline+2);
  });
});
