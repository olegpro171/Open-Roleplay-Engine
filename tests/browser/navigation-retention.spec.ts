import { expect } from '@playwright/test';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';
import { navigateWorkspace } from './workspace-navigation';
import { openChatTool, revealRequestJson } from './chat-tools';
import { selectLibraryCategory } from './library-card-helpers';

test('returning to Story keeps the selected saved suggestion and submits its text', async ({ page }) => {
  const scene = await setupScene(page, 'Mira waits.');
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  await expect(panel.getByRole('button', { name: 'Send' })).toBeEnabled();
  await scene.setMode('markdown');
  await page.route('https://example.com/reply.png', route => route.fulfill({ status: 404 }));
  await panel.getByRole('button', { name: 'Next suggestion' }).click();
  await expect(panel.getByText(/Mara says/)).toBeVisible();
  await scene.write('/__test/finish', {});
  await panel.getByRole('button', { name: 'Previous suggestion' }).click();
  const first = 'The lantern flickers. 🕯';
  await expect(panel.getByText(first, { exact: true })).toBeVisible();
  await navigateWorkspace(page, 'Libraries');
  const reads: string[] = [];
  page.on('request', request => { if (request.url().includes('/suggestions/')) reads.push(request.url()); });
  // Capture the first DOM commit that contains the panel. A later successful
  // text assertion alone would miss the loading frame that moves the chat.
  const [firstRender] = await Promise.all([
    page.evaluate(() => new Promise<string>(resolve => {
      const observer = new MutationObserver(() => {
        const panel = document.querySelector('.suggestion-panel');
        if (panel) {
          observer.disconnect();
          resolve(panel.textContent ?? '');
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    })),
    navigateWorkspace(page, 'Story'),
  ]);
  expect(firstRender).toContain(first);
  expect(firstRender).not.toContain('Loading suggestion');
  await expect(panel.getByRole('textbox', { name: 'Suggestion version' })).toHaveValue('1');
  await expect(panel.getByText(first, { exact: true })).toBeVisible();
  expect(reads).toEqual([]);
  await scene.setMode('normal');
  await page.locator('.composer').getByRole('button', { name: 'Send', exact: true }).click();
  await expect(panel).toHaveCount(0);
  expect((await scene.state()).turns.at(-1)?.user.text).toBe(first);
});

test('memory opens again without duplicate reads and guards unsaved settings on exit', async ({ page }) => {
  const scene = await setupScene(page, 'Mira waits.');
  const reads: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/tools') || path.endsWith('/context/plan')) reads.push(path);
  });
  const target = page.getByLabel('Input target', { exact: true });
  await openChatTool(page, 'Inspect memory');
  await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
  await expect(target).toHaveValue('20000');
  await expect(page.getByTestId('memory-status')).toBeAttached();
  await page.keyboard.press('Escape');
  await openChatTool(page, 'Inspect memory');
  await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
  await expect(target).toHaveValue('20000');
  expect(reads).toHaveLength(2);
  await target.fill('19000');
  await target.press('Tab');
  await page.keyboard.press('Escape');
  const warning = page.getByRole('dialog', { name: 'Leave editor?' });
  await warning.getByRole('button', { name: 'Go back' }).click();
  await expect(target).toHaveValue('19000');
  await navigateWorkspace(page, 'Libraries');
  await warning.getByRole('button', { name: 'Leave editor' }).click();
  await expect(target).toHaveCount(0);
  const old = await scene.state();
  const { title, characterId, personaId } = old.settings;
  const updated = page.waitForResponse(response => response.ok() && response.url().includes('/story?'));
  await scene.write(`/api/chats/${scene.chatId}/selections`, {
    revision: old.revision, settings: { title, characterId: characterId ?? null, personaId: personaId ?? null, targetInputTokens: 18000 },
  }, 'PUT');
  await updated;
  await navigateWorkspace(page, 'Story');
  await openChatTool(page, 'Inspect memory');
  await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
  await expect(target).toHaveValue('18000');
  await expect(page.getByTestId('memory-status')).toBeAttached();
  await expect.poll(() => reads.length).toBe(4);
});

test('Library searches survive navigation and stay specific to their category', async ({ page }) => {
  await setupScene(page, 'Mira waits.');
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Characters');
  const search = page.getByRole('searchbox').first();
  await search.fill('Mira');
  await selectLibraryCategory(page, 'Connections');
  await expect(search).toHaveValue('');
  await search.fill('Opening');
  await navigateWorkspace(page, 'Story');
  await navigateWorkspace(page, 'Libraries');
  await expect(search).toHaveValue('Opening');
  await selectLibraryCategory(page, 'Characters');
  await expect(search).toHaveValue('Mira');
});

test('Story and Memory reuse their own input estimates on return', async ({ page }) => {
  await setupScene(page, 'Mira waits.');
  const estimate = page.locator('.chat-details .sidebar-request dd');
  await expect(estimate).toHaveText(/^≈ [\d,]+ tokens$/);
  await expect(page.locator('.chat-details .sidebar-limit')).toHaveText('Input target20,000');
  const continuation = await estimate.innerText();
  const reads: unknown[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/preview')) reads.push(request.postDataJSON());
  });
  const nextEstimate = page.waitForResponse(response => response.ok() && new URL(response.url()).pathname.endsWith('/preview'));
  await openChatTool(page, 'Inspect memory');
  const { budget } = await (await nextEstimate).json();
  const memory = `≈ ${budget.inputTokens.toLocaleString('en-US')} tokens`;
  await expect(estimate).toHaveText(memory);
  await page.keyboard.press('Escape');
  await expect(estimate).toHaveText(continuation);
  await openChatTool(page, 'Inspect memory');
  await expect(estimate).toHaveText(memory);
  expect(reads).toEqual([expect.objectContaining({ detail: 'estimate', text: '' })]);
});

test('the inspector reuses the visible history page and saved body when switching sources', async ({ page }) => {
  const scene = await setupScene(page, 'Mira waits.');
  await page.getByLabel('Your next turn').fill('I wait.');
  await page.locator('.composer').getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
  const lists: string[] = [], bodies: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/requests')) lists.push(path);
    if (/\/requests\/generation\/[^/]+$/.test(path)) bodies.push(path);
  });
  await openChatTool(page, 'Request inspector');
  const source = page.getByRole('button', { name: 'Inspect request', exact: true });
  const chooseSaved = async () => {
    await source.click();
    await page.getByRole('dialog').getByRole('button', { name: /succeeded/ }).click();
    await page.getByRole('tab', { name: 'Request' }).click();
    await expect(await revealRequestJson(page)).toHaveValue(/I wait\./);
  };
  await chooseSaved();
  const initialLists = lists.length;
  await source.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Next request', exact: true }).click();
  await chooseSaved();
  expect(lists).toHaveLength(initialLists);
  expect(bodies).toHaveLength(1);
  expect(await scene.calls()).toHaveLength(1);
});

test('Settings polls installed languages without refetching unchanged Russian or build information', async ({ page }) => {
  await setupScene(page);
  const packs: string[] = [], builds: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/localization/ru')) packs.push(path);
    if (path.endsWith('/about')) builds.push(path);
  });
  await navigateWorkspace(page, 'Settings');
  await expect(page.locator('.about-version')).toBeAttached();
  await page.getByRole('combobox', { name: 'Interface language' }).click();
  await page.getByRole('option', { name: 'Русский' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await navigateWorkspace(page, 'История');
  const poll = page.waitForResponse(response => response.ok() && response.url().endsWith('/localization/reload'));
  await navigateWorkspace(page, 'Настройки');
  await poll;
  await expect(page.locator('.about-version')).toBeAttached();
  // Observe another poll so the previous discovery has finished applying.
  await page.waitForResponse(response => response.ok() && response.url().endsWith('/localization/reload'));
  expect(packs).toHaveLength(1);
  expect(builds).toHaveLength(1);
});
