import { navigateWorkspace } from './workspace-navigation';
import { devices, expect, type Locator } from '@playwright/test';
import { test } from './appearance-test';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import type { ChatSnapshot } from '../../src/shared/contracts';
import type { LibrarySnapshot } from '../../src/shared/library';
import { syntheticReasoningStart, syntheticReasoningTail } from '../support/mock-provider';

test.afterEach(async ({ request }) => {
  await request.post('/__test/mode', { data: { mode: 'normal' } });
});

for (const theme of themeSchema.options) for (const width of (theme === 'dark' ? [1280, 390, 320] : [1280, 390])) test(`streams and saves separate turn reasoning in ${theme} at ${width}px`, async ({ page, request, setAppearance }) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width, height: 844 });
  if (width <= 390) {
    // Exercise the iOS composer inset that leaves room to cover the input.
    await page.addInitScript(userAgent => Object.defineProperty(navigator, 'userAgent', { get: () => userAgent }),
      devices['iPhone 13'].userAgent);
  }
  const session = await request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  const command = async (url: string, data: unknown) => {
    const response = await page.request.post(url, { headers: { Origin: 'http://127.0.0.1:4173' }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const appearancePath = '/api/application/appearance';
  const readAppearance = async () => appearanceStatusSchema.parse(await page.request.get(appearancePath).then(response => response.json()));
  await setAppearance({ theme, showReasoningDuringGeneration: false });
  const library = await page.request.get('/api/library').then(response => response.json() as Promise<LibrarySnapshot>);
  const { endpoint } = await request.get('/__test/endpoint').then(response => response.json());
  const connection = await command('/api/library', { revision: library.revision, kind: 'connections', data: { name: `Reasoning ${width}`, model: 'synthetic-roleplay', endpoint, contextWindow: 100000, maxOutputTokens: 1000, customParameters: {} } });
  const chat = await command('/api/chats', { title: `Reasoning proof ${width}`, targetInputTokens: 10000, connectionId: connection.id, promptId: 'default', characterId: null, personaId: null });
  const state = () => page.request.get(`/api/chats/${chat.id}`).then(response => response.json() as Promise<ChatSnapshot>);
  await page.evaluate(id => localStorage.setItem('roleplay-chat', id), chat.id);
  await page.reload();
  await request.post('/__test/mode', { data: { mode: 'reasoning' } });
  await page.getByLabel('Your next turn').fill(Array(18).fill('I enter the tower.').join('\n\n'));
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
  const preview = turn.getByLabel('Latest model reasoning', { exact: true });
  const controls = turn.getByRole('group', { name: 'Turn controls', exact: true });
  const moreActions = (scope: Locator) => scope.getByRole('button', { name: 'More turn actions', exact: true });
  const more = moreActions(controls);
  const menu = page.getByRole('menu', { name: 'More turn actions', exact: true });
  const reasoningAction = menu.getByRole('menuitem', { name: 'Reasoning', exact: true });
  async function openMenu(scope = controls) {
    const trigger = moreActions(scope);
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click();
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem').first()).not.toBeFocused();
  }
  async function openReasoning(scope = controls) {
    await openMenu(scope);
    await reasoningAction.click();
  }
  async function checkReasoningAvailable(available = true, scope = controls) {
    await openMenu(scope);
    await expect(reasoningAction).toHaveCount(available ? 1 : 0);
    await page.keyboard.press('Escape');
  }
  const reply = turn.locator('.part.assistant > .prose');
  await expect(preview).toHaveCount(0);
  // Give the same menu ample room below the trigger before testing the bottom edge.
  await page.setViewportSize({ width, height: 1400 });
  await openMenu();
  const roomyTrigger = await more.boundingBox();
  const roomyMenu = await menu.boundingBox();
  if (!roomyTrigger || !roomyMenu) throw new Error('Missing live turn menu');
  expect(roomyMenu.y).toBeGreaterThan(roomyTrigger.y + roomyTrigger.height);
  await reasoningAction.click();
  const popup = page.getByRole('dialog', { name: 'Model reasoning', exact: true });
  await expect(page.getByLabel('Model reasoning stream', { exact: true })).toHaveText(syntheticReasoningStart);
  await page.mouse.click(2, 2);
  await expect(popup).toHaveCount(0);
  await expect(more).not.toBeFocused();
  await page.setViewportSize({ width, height: 844 });
  await page.reload();
  await checkReasoningAvailable();
  await expect(preview).toHaveCount(0);
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Chats & presets', exact: true }).click();
  const checkbox = page.getByRole('checkbox', { name: 'Show reasoning during generation', exact: true });
  await expect(checkbox).not.toBeChecked();
  await page.screenshot({ path: `test-results/reasoning-settings-${theme}-${width}.png`, fullPage: true });
  await checkbox.check();
  await expect.poll(async () => (await readAppearance()).settings.showReasoningDuringGeneration).toBe(true);
  await navigateWorkspace(page, 'Story');
  await expect(preview).toContainText('Reasoning line 80');
  await expect(reply).toHaveText('Reasoning…');
  const previewBox = await preview.boundingBox(), replyBox = await reply.boundingBox();
  expect(previewBox && replyBox && previewBox.y + previewBox.height <= replyBox.y).toBe(true);
  expect(previewBox?.height).toBeLessThan(110);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `test-results/reasoning-preview-${theme}-${width}.png`, fullPage: true });

  await openMenu();
  const edgeTrigger = await more.boundingBox();
  const edgeMenu = await menu.boundingBox();
  const composer = await page.locator('.composer').boundingBox();
  if (!edgeTrigger || !edgeMenu || !composer) throw new Error('Missing live turn menu or composer');
  expect(edgeTrigger.y + edgeTrigger.height).toBeLessThan(composer.y);
  expect(composer.y - (edgeTrigger.y + edgeTrigger.height)).toBeLessThan(edgeMenu.height);
  expect(edgeMenu.y).toBeGreaterThanOrEqual(0);
  expect(edgeMenu.y + edgeMenu.height).toBeLessThan(edgeTrigger.y);
  const transcript = page.locator('.transcript');
  const scrollTop = () => transcript.evaluate(node => node.scrollTop);
  const openingScrollTop = await scrollTop();
  // Revealing the trigger can queue a notification that arrives after the menu opens.
  await transcript.dispatchEvent('scroll');
  expect(await scrollTop()).toBe(openingScrollTop);
  await expect(menu).toBeVisible();
  await expect(menu).toBeFocused();
  await page.screenshot({ path: `test-results/turn-menu-live-${theme}-${width}.png` });
  await page.keyboard.press('Escape');

  await more.scrollIntoViewIfNeeded();
  await more.press('Enter');
  await expect(reasoningAction).not.toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(reasoningAction).toBeFocused();
  await expect(menu.getByRole('menuitem', { name: 'Delete turn', exact: true })).toBeDisabled();
  await reasoningAction.press('Enter');
  await expect(popup.getByRole('heading', { level: 2 })).toBeFocused();
  const stream = popup.getByLabel('Model reasoning stream', { exact: true });
  await expect(stream).toHaveText(syntheticReasoningStart);
  await expect.poll(() => stream.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThan(2);
  const followingHeight = await stream.evaluate(node => node.getBoundingClientRect().height);
  // One short wheel movement must hold the reading position through the next chunk.
  const readingTop = await stream.evaluate(node => node.scrollTop - 16);
  await stream.hover();
  await page.mouse.wheel(0, -16);
  await expect.poll(() => stream.evaluate(node => node.scrollTop)).toBeCloseTo(readingTop, 0);
  await request.post('/__test/finish', { data: {} });
  await expect(stream).toHaveText(syntheticReasoningStart + syntheticReasoningTail);
  expect(await stream.evaluate(node => node.scrollTop)).toBeCloseTo(readingTop, 0);
  const latestReasoning = popup.getByRole('button', { name: 'Latest reasoning', exact: true });
  await expect(latestReasoning).toBeInViewport();
  expect(await stream.evaluate(node => node.getBoundingClientRect().height)).toBe(followingHeight);
  await page.screenshot({ path: `test-results/reasoning-popup-${theme}-${width}.png`, fullPage: true });
  await latestReasoning.press('Enter');
  await expect.poll(() => stream.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThan(2);
  await expect(latestReasoning).toHaveCount(0);
  await expect(stream).toBeFocused();
  expect(await stream.evaluate(node => node.getBoundingClientRect().height)).toBe(followingHeight);
  await popup.press('Escape');
  await expect(popup).toHaveCount(0);
  await expect(more).toBeFocused();
  expect((await state()).generations[0].status).toBe('running');
  await page.reload();
  await expect(preview).toContainText('The newest thought');
  await expect(reply).toHaveText('Reasoning…');
  await openReasoning();
  await expect(stream).toHaveText(syntheticReasoningStart + syntheticReasoningTail);
  await request.post('/__test/finish', { data: {} });
  await expect(reply).toHaveText('The lantern');
  await expect(preview).toHaveCount(0);
  await expect(popup).toBeVisible();
  await expect(stream).toHaveText(syntheticReasoningStart + syntheticReasoningTail);
  expect((await state()).generations[0].status).toBe('running');
  await request.post('/__test/finish', { data: {} });
  await expect(popup.getByText('Saved reasoning', { exact: true })).toBeVisible();
  await expect(stream).toHaveText(syntheticReasoningStart + syntheticReasoningTail);
  await popup.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(reply).toHaveText('The lantern flickers. 🕯');
  await expect(preview).toHaveCount(0);
  // The footer must fit even when all direct actions are available.
  await controls.scrollIntoViewIfNeeded();
  await expect.poll(() => controls.locator('.turn-actions').evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
  const selector = controls.getByRole('group', { name: 'Response versions', exact: true });
  const selectorBox = await selector.boundingBox();
  const replyBottom = await reply.boundingBox();
  if (!selectorBox || !replyBottom) throw new Error('Missing turn footer');
  expect(selectorBox.y).toBeGreaterThanOrEqual(replyBottom.y + replyBottom.height);
  const compact = width <= 390;
  for (const name of ['Edit input', 'Edit response', 'Regenerate…', ...(compact ? [] : ['Pin']), 'More turn actions']) {
    const action = controls.getByRole('button', { name, exact: true });
    await expect(action).toBeEnabled();
    const box = await action.boundingBox();
    if (!box) throw new Error(`Missing ${name}`);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(Math.abs(box.y + box.height / 2 - selectorBox.y - selectorBox.height / 2)).toBeLessThan(2);
  }
  await expect(turn.locator('.turn-heading button, .part-heading button')).toHaveCount(0);
  await page.screenshot({ path: `test-results/turn-controls-${theme}-${width}.png`, fullPage: true });
  await openMenu();
  await expect(menu.getByRole('menuitem')).toHaveText(['Reasoning', ...(compact ? ['Pin'] : []), 'Branch', 'Add response variant',
    'Attach picture to input', 'Attach picture to response', 'Delete turn']);
  const menuBox = await menu.boundingBox();
  if (!menuBox) throw new Error('Missing turn menu');
  expect(menuBox.x).toBeGreaterThanOrEqual(0);
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(width);
  expect(menuBox.y).toBeGreaterThanOrEqual(0);
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(844);
  await page.screenshot({ path: `test-results/turn-menu-${theme}-${width}.png`, fullPage: true });
  await page.keyboard.press('End');
  await expect(menu.getByRole('menuitem', { name: 'Delete turn', exact: true })).toBeFocused();
  await page.mouse.wheel(0, -100);
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();
  await openMenu();
  const beforeScroll = await scrollTop();
  await transcript.evaluate(node => { node.scrollTop -= 32; });
  await expect.poll(scrollTop).toBeLessThan(beforeScroll);
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();
  if (theme === 'dark' && width === 1280) {
    // These viewports straddle the footer's 420px and 820px container queries.
    for (const viewportWidth of [459, 461, 1173, 1175]) {
      await page.setViewportSize({ width: viewportWidth, height: 844 });
      await expect.poll(() => controls.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
      await openMenu();
      await page.screenshot({ path: `test-results/turn-menu-dark-${viewportWidth}.png` });
      await page.keyboard.press('Escape');
    }
    await page.setViewportSize({ width, height: 844 });
  }
  await page.reload();
  await checkReasoningAvailable();
  await expect(preview).toHaveCount(0);
  // Saved reasoning remains accessible after switching the preview off again.
  const visibleAppearance = await readAppearance();
  expect((await page.request.put(appearancePath, { headers: { Origin: 'http://127.0.0.1:4173' }, data: {
    revision: visibleAppearance.revision, settings: { ...visibleAppearance.settings, showReasoningDuringGeneration: false },
  } })).ok()).toBe(true);
  await page.reload();
  // A failed reasoning fetch retains the chat and offers an explicit retry.
  const reasoningUrl = `**/api/chats/${chat.id}/generations/*/reasoning`;
  await page.route(reasoningUrl, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Synthetic reasoning fetch failure' }) }));
  await openReasoning();
  await expect(popup.getByRole('alert')).toContainText('Synthetic reasoning fetch failure');
  await page.unroute(reasoningUrl);
  let savedReads = 0;
  page.on('request', request => { if (new URL(request.url()).pathname.endsWith('/reasoning')) savedReads++; });
  await popup.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(stream).toHaveText(syntheticReasoningStart + syntheticReasoningTail);
  await popup.getByRole('button', { name: 'Close', exact: true }).click();
  await openReasoning();
  await expect(stream).toHaveText(syntheticReasoningStart + syntheticReasoningTail);
  expect(savedReads).toBe(1);
  await popup.getByRole('button', { name: 'Close', exact: true }).click();

  const hiddenAppearance = await readAppearance();
  expect((await page.request.put(appearancePath, { headers: { Origin: 'http://127.0.0.1:4173' }, data: {
    revision: hiddenAppearance.revision, settings: { ...hiddenAppearance.settings, showReasoningDuringGeneration: true },
  } })).ok()).toBe(true);
  await page.reload();
  // Cancelling a replacement restores the selected response and its own reasoning.
  await turn.getByRole('button', { name: 'Next response', exact: true }).click();
  await expect(reply).toHaveText('Reasoning…');
  await expect(preview).toContainText('Reasoning line 80');
  await expect(preview).not.toContainText('The newest thought');
  await openReasoning();
  const active = (await state()).generations[0];
  await command(`/api/generations/${active.id}/cancel`, {});
  await expect(popup).toHaveCount(0);
  await expect(reply).toHaveText('The lantern flickers. 🕯');
  await expect(preview).toHaveCount(0);
  await openReasoning();
  await expect(stream).toHaveText(syntheticReasoningStart + syntheticReasoningTail);
  await popup.getByRole('button', { name: 'Close', exact: true }).click();
  expect((await state()).turns[0].variants).toHaveLength(1);
  await request.post('/__test/mode', { data: { mode: 'normal' } });
  await turn.getByRole('button', { name: 'Next response', exact: true }).click();
  await expect(turn.getByRole('textbox', { name: 'Response version', exact: true })).toHaveValue('2');
  await expect(preview).toHaveCount(0);
  await checkReasoningAvailable(false);
  await turn.getByRole('button', { name: 'Previous response', exact: true }).click();
  await expect(preview).toHaveCount(0);
  await openReasoning();
  await expect(stream).toHaveText(syntheticReasoningStart + syntheticReasoningTail);
  await popup.getByRole('button', { name: 'Close', exact: true }).click();
  await turn.getByRole('button', { name: 'Next response', exact: true }).click();
  await expect(preview).toHaveCount(0);
  await checkReasoningAvailable(false);
  await page.getByLabel('Your next turn').fill('I return the lantern.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const next = page.getByRole('article', { name: 'Turn 2', exact: true });
  await expect(next.locator('.part.assistant > .prose')).toHaveText('The lantern flickers. 🕯');
  await checkReasoningAvailable(false, next);
  const outgoing = (await state()).generations[0].request?.body;
  expect(JSON.stringify(outgoing)).not.toContain('Reasoning line');
  expect(JSON.stringify(outgoing)).not.toContain('The newest thought');

  // Direct edits and deletion through More operate on this turn's saved state.
  const nextControls = next.getByRole('group', { name: 'Turn controls', exact: true });
  await nextControls.getByRole('button', { name: 'Edit input', exact: true }).click();
  await page.getByLabel('Edit user text', { exact: true }).fill('I leave the lantern by the door.');
  await page.getByRole('button', { name: 'Save edit', exact: true }).click();
  await expect(next.locator('.part.user > .prose')).toHaveText('I leave the lantern by the door.');
  expect((await state()).turns[1].user.text).toBe('I leave the lantern by the door.');
  await nextControls.getByRole('button', { name: 'Edit response', exact: true }).click();
  await page.getByLabel('Edit assistant text', { exact: true }).fill('The keeper nods.');
  await page.getByRole('button', { name: 'Save edit', exact: true }).click();
  await expect(next.locator('.part.assistant > .prose')).toHaveText('The keeper nods.');
  expect((await state()).turns[1].assistant.text).toBe('The keeper nods.');
  const deleteAction = menu.getByRole('menuitem', { name: 'Delete turn', exact: true });
  const deletion = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Delete turn', exact: true }) });
  await openMenu(nextControls);
  await deleteAction.click();
  await expect(deletion).toBeVisible();
  await page.mouse.click(2, 2);
  await expect(deletion).toHaveCount(0);
  await expect(moreActions(nextControls)).not.toBeFocused();
  expect((await state()).turns).toHaveLength(2);
  await openMenu(nextControls);
  await deleteAction.click();
  await deletion.getByRole('button', { name: 'Delete turn', exact: true }).click();
  await expect(next).toHaveCount(0);
  expect((await state()).turns).toHaveLength(1);
  await page.reload();
  await expect(page.getByRole('article')).toHaveCount(1);

  // A stopped first attempt also hides its preview and retains saved reasoning.
  await request.post('/__test/mode', { data: { mode: 'reasoning' } });
  await page.getByLabel('Your next turn').fill('I think again.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(next.getByLabel('Latest model reasoning', { exact: true })).toBeVisible();
  await next.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(next.locator('.part.assistant > .prose')).toHaveText('Generation cancelled.');
  await expect(next.getByLabel('Latest model reasoning', { exact: true })).toHaveCount(0);
  await openReasoning(next);
  await expect(stream).toHaveText(syntheticReasoningStart);
  await popup.getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload();
  await checkReasoningAvailable(true, next);
  await expect(next.getByLabel('Latest model reasoning', { exact: true })).toHaveCount(0);
});
