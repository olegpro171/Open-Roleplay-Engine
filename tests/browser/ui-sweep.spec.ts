import { navigateWorkspace } from './workspace-navigation';
import { devices, expect, type Page } from '@playwright/test';
import { test } from './appearance-test';
import { openChatTool, openSidebarPromptPeek } from './chat-tools';
import { themeSchema } from '../../src/shared/appearance';
import type { ChatSnapshot, RequestPreview } from '../../src/shared/contracts';
import type { LibrarySnapshot } from '../../src/shared/library';

async function setup(page: Page, targetInputTokens = 20_000) {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  const post = async (url: string, data: unknown, method = 'POST') => {
    const response = await page.request.fetch(url, { method, headers: { Origin: 'http://127.0.0.1:4173' }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  const connection = await post('/api/library', { kind: 'connections', revision: library.revision, data: {
    name: 'Sweep mock', endpoint, model: 'synthetic-roleplay', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {},
  } });
  const chat = await post('/api/chats', { title: `Sweep ${test.info().testId}`, connectionId: connection.id,
    promptId: 'default', characterId: null, personaId: null, contextPresetId: 'default-context', targetInputTokens, memoryMode: 'target' });
  let snapshot: ChatSnapshot = await page.request.get(`/api/chats/${chat.id}`).then(response => response.json());
  // Both parts of this turn exceed the available editing height.
  await post(`/api/__test/transcripts/${chat.id}`, { revision: snapshot.revision, turns: [{ complete: true,
    user: 'The traveller enters the tower.\n'.repeat(15), assistant: 'The keeper describes the distant mountains.\n'.repeat(60),
  }] }, 'PUT');
  snapshot = await page.request.get(`/api/chats/${chat.id}`).then(response => response.json());
  await page.evaluate(id => localStorage.setItem('roleplay-chat', id), chat.id);
  await page.reload();
  await expect(page.getByLabel('Your next turn')).toBeVisible();
  return snapshot;
}

for (const theme of themeSchema.options) test(`Prompt Peek stays in place while the current input is counted in ${theme}`, async ({ page, setAppearance }, testInfo) => {
  await setup(page);
  await setAppearance({ theme });
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/preview', async route => {
    if (route.request().postDataJSON().detail === 'full') await gate;
    await route.continue();
  });
  await page.getByLabel('Your next turn').fill('I listen at the door.');
  await openSidebarPromptPeek(page);
  const peek = page.getByRole('dialog', { name: 'Prompt peek' });
  const counting = peek.getByText('Counting current input…', { exact: true });
  const close = peek.getByRole('button', { name: 'Close peek', exact: true });
  const widths = [1440, 801, 800, 390];
  const loadingBounds = [];
  try {
    await expect(counting).toBeVisible();
    for (const width of widths) {
      await page.setViewportSize({ width, height: 844 });
      loadingBounds.push({ dialog: await peek.boundingBox(), close: await close.boundingBox() });
      const centerOffset = await counting.evaluate(label => {
        const dialog = label.closest('dialog')!;
        const header = dialog.querySelector('.peek-heading')!.getBoundingClientRect();
        const bounds = dialog.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(label);
        const text = range.getBoundingClientRect();
        return {
          x: (text.left + text.right - bounds.left - bounds.right) / 2,
          y: (text.top + text.bottom - header.bottom - bounds.bottom) / 2,
        };
      });
      expect(Math.abs(centerOffset.x)).toBeLessThan(2);
      expect(Math.abs(centerOffset.y)).toBeLessThan(8);
      if (width === 1440 || width === 390) await peek.screenshot({ path: testInfo.outputPath(`loading-${width}.png`) });
    }
  } finally { release(); }
  await expect(peek.getByRole('heading', { name: 'Assembled prompt' })).toBeVisible();
  for (const [index, width] of widths.entries()) {
    await page.setViewportSize({ width, height: 844 });
    expect({ dialog: await peek.boundingBox(), close: await close.boundingBox() }).toEqual(loadingBounds[index]);
  }
});

for (const width of [1440, 390]) test(`next request updates automatically and retries failed previews at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await setup(page, 300);
  await openChatTool(page, 'Request inspector');
  const inspector = page.getByRole('region', { name: 'Request inspector', exact: true });
  const budgetWarning = inspector.getByRole('status').filter({ hasText: 'The estimated input exceeds your target.' });
  await expect(budgetWarning).toBeVisible();
  await page.route('**/preview', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Preview temporarily unavailable.' }) }));
  await navigateWorkspace(page, 'Story');
  await page.getByLabel('Your next turn').fill('A new unsent turn.');
  await openChatTool(page, 'Request inspector');
  await expect(page.getByRole('button', { name: 'Inspect request', exact: true })).toHaveText('Next request');
  const previewFailure = inspector.getByRole('alert').filter({ hasText: 'Preview temporarily unavailable.' });
  await expect(previewFailure).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('preview-error.png') });
  await page.unroute('**/preview');
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/preview', async route => {
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  });
  const refreshed = page.waitForResponse(response => response.url().endsWith('/preview') && response.ok());
  try {
    await previewFailure.getByRole('button', { name: 'Retry preview', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Retry preview', exact: true })).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: 'Counting current input…' })).toBeVisible();
  } finally { release(); }
  const response = await refreshed;
  const result: RequestPreview = await response.json();
  expect(result.body.messages.filter(message => message.role === 'user').at(-1)?.content).toBe('A new unsent turn.');
  await expect(page.getByRole('button', { name: 'Retry preview', exact: true })).toHaveCount(0);
  await expect(page.getByText('Preview temporarily unavailable.', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('tabpanel', { name: 'Messages', exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('next-request.png') });
  await budgetWarning.getByRole('button', { name: 'Inspect memory', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Inspect memory', exact: true })).toBeVisible();
});

for (const width of [1440, 390]) test(`long edits scroll inside the composer with both actions in reach at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  const before = await setup(page);
  const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
  for (const [action, label] of [['Edit input', 'Edit user text'], ['Edit response', 'Edit assistant text']]) {
    await turn.getByRole('button', { name: action, exact: true }).click();
    const form = page.locator('form.composer');
    const editor = form.getByRole('textbox', { name: label, exact: true });
    await expect(editor).toBeFocused();
    await editor.fill('Unsaved edited line.\n'.repeat(100));
    await editor.evaluate(field => { field.scrollTop = 0; });
    await editor.hover();
    await page.mouse.wheel(0, 20_000);
    await expect.poll(() => editor.evaluate(field => field.scrollHeight - field.clientHeight - field.scrollTop)).toBeLessThan(2);
    await expect(form.getByRole('button', { name: 'Save edit' })).toBeInViewport({ ratio: 1 });
    await expect(form.getByRole('button', { name: 'Cancel edit' })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: test.info().outputPath(`${action}-composer.png`) });
    await page.getByRole('button', { name: 'Cancel edit', exact: true }).click();
  }
  const saved: ChatSnapshot = await page.request.get(`/api/chats/${before.id}`).then(response => response.json());
  expect(saved.turns).toEqual(before.turns);
});

test('individual timeline turns have immediate hints and the context shortcut opens the saved preset', async ({ page }) => {
  const snapshot = await setup(page);
  const preset = snapshot.context.preset;
  if (!preset) throw new Error('Expected the saved memory preset');
  await openChatTool(page, 'Inspect memory');
  await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole('button', { name: 'Edit memory preset', exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`context-preset-shortcut-${width}.png`) });
  }
  await page.getByRole('tab', { name: 'Current memory', exact: true }).click();
  await page.locator('.turn-tick').first().hover();
  await expect(page.getByRole('tooltip')).toContainText('Turn 1');
  await page.screenshot({ path: test.info().outputPath('memory-tooltip.png') });
  await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
  await page.getByLabel('Input target', { exact: true }).fill('21000');
  await expect(page.getByRole('button', { name: 'Edit memory preset', exact: true })).toBeDisabled();
  await page.getByLabel('Input target', { exact: true }).fill(String(snapshot.settings.targetInputTokens));
  await page.getByRole('button', { name: 'Edit memory preset', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(preset.name);
  const minimumLabel = preset.minTailTokens === undefined ? 'Minimum verbatim turns' : 'Minimum verbatim tokens';
  const minimum = page.getByLabel(minimumLabel, { exact: true });
  await expect(minimum).toBeVisible();
  await expect(minimum).toHaveValue(String(preset.minTailTokens ?? preset.minTail));
});

test.describe('iPhone turn editing', () => {
  const device = devices['iPhone 13'];
  test.use({ userAgent: device.userAgent, viewport: device.viewport, isMobile: device.isMobile,
    hasTouch: device.hasTouch, deviceScaleFactor: device.deviceScaleFactor });
  test('touch scrolling a long edit leaves its controls in reach', async ({ page }) => {
    await setup(page);
    await page.getByRole('button', { name: 'Edit response', exact: true }).click();
    const scroller = page.locator('.composer-scrollport').filter({ has: page.getByLabel('Edit assistant text') });
    await scroller.evaluate(node => { node.scrollTop = 0; });
    const bounds = await scroller.boundingBox();
    if (!bounds) throw new Error('Edit field must be visible');
    const session = await page.context().newCDPSession(page);
    try {
      const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height - 50;
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let step = 1; step <= 8; step++) await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ x, y: y - step * 25 }],
      });
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect.poll(() => scroller.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
      await expect(page.getByRole('button', { name: 'Save edit', exact: true })).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    } finally { await session.detach(); }
  });
});
