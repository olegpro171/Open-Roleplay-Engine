import { navigateWorkspace } from './workspace-navigation';
import { openNewChatSettings, openBlankChatFixture } from './chat-tools';
import { confirmLeaveEditor, openLibraryActions, selectLibraryCategory } from './library-card-helpers';
import { expect, test, type Page } from '@playwright/test';
import { defaultPrompt, type LibraryKind, type LibrarySnapshot } from '../../src/shared/library';
import { defaultContextPreset } from '../../src/shared/context';
import { russianContextPreset } from '../../src/shared/default-context-preset';
import { newLorebook, newLoreEntry } from '../../src/shared/lorebook';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';

const categoryNames = ['Chats', 'Characters', 'Personas', 'Lorebooks', 'Prompts', 'Connections', 'Memory presets'];

async function login(page: Page) {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await navigateWorkspace(page, 'Libraries');
}

async function library(page: Page): Promise<LibrarySnapshot> {
  return page.request.get('/api/library').then(response => response.json());
}

async function addRecord(page: Page, kind: LibraryKind, data: object) {
  const response = await page.request.post('/api/library', {
    headers: { Origin: new URL(page.url()).origin },
    data: { kind, revision: (await library(page)).revision, data },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

test.describe('phone editor scroll recovery', () => {
  test.use({ hasTouch: true, isMobile: true });
  for (const height of [500, 900]) test(`closing a moving phone editor restores a short library at ${height}px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height });
    await login(page);
    const name = `Momentum character ${height} run ${test.info().repeatEachIndex}`;
    await addRecord(page, 'characters', { name, description: 'A long source field.\n'.repeat(150), personality: '', scenario: '', first_mes: '', mes_example: '' });
    await selectLibraryCategory(page, 'Characters');
    const search = page.getByRole('searchbox', { name: 'Search characters', exact: true });
    await search.fill(name);
    const content = page.getByRole('region', { name: 'Characters', exact: true });
    await expect(content.getByRole('article')).toHaveCount(1);
    const scroller = page.locator('main.library-layout');
    const edit = content.getByRole('heading').getByRole('button');
    const scrollTop = () => scroller.evaluate(node => node.scrollTop);
    for (const action of ['Cancel', 'Save']) {
      await edit.scrollIntoViewIfNeeded();
      const listPosition = await scrollTop();
      await edit.click();
      await scroller.evaluate(node => { node.scrollTop = 600; });
      await expect.poll(scrollTop).toBeGreaterThan(0);
      const session = await page.context().newCDPSession(page);
      const x = 380, y = height - 100;
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let step = 1; step <= 6; step++) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - step * 18 }] });
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.getByRole('group', { name: 'Editor actions', exact: true }).getByRole('button', { name: action, exact: true }).click();
      await expect(search).toHaveValue(name);
      await expect(scroller).toHaveCSS('overflow-y', 'auto');
      await expect.poll(scrollTop).toBe(listPosition);
      await expect(edit).toBeInViewport();
      await session.detach();
    }
  });
});

test.describe('phone category switching', () => {
  test.use({ hasTouch: true, isMobile: true });

  for (const height of [844, 370]) test(`swiping categories does not leave a hover highlight at ${height}px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height });
    await login(page);
    const picker = await selectLibraryCategory(page, 'Chats');
    await picker.tap();
    const list = page.getByRole('listbox', { name: 'Library categories' });
    const option = list.getByRole('option', { name: 'Personas', exact: true });
    const bounds = await option.boundingBox();
    if (!bounds) throw new Error('Missing category option');
    const idleFill = await option.evaluate(element => getComputedStyle(element).backgroundColor);
    const x = Math.round(bounds.x + bounds.width / 2);
    const y = Math.round(bounds.y + bounds.height / 2);
    const session = await page.context().newCDPSession(page);
    try {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await expect(option).not.toHaveCSS('background-color', idleFill);
      for (const distance of [2, 18, 36, 54, 72, 90]) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - distance }] });
      }
      await expect(option).toHaveCSS('background-color', idleFill);
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally {
      await session.detach();
    }
    await expect(list).toBeVisible();
    await expect(list.getByRole('option', { selected: true })).toHaveText('Chats');
    await expect(option).toHaveCSS('background-color', idleFill);
    if (height === 370) await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  });

  test('highlights a held category, clears a cancelled touch, and selects on release', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page);
    const picker = await selectLibraryCategory(page, 'Chats');
    await picker.tap();
    const list = page.getByRole('listbox', { name: 'Library categories' });
    const option = list.getByRole('option', { name: 'Connections', exact: true });
    const bounds = await option.boundingBox();
    if (!bounds) throw new Error('Missing category option');
    const idleFill = await option.evaluate(element => getComputedStyle(element).backgroundColor);
    const point = { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) };
    const session = await page.context().newCDPSession(page);
    try {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await expect(option).not.toHaveCSS('background-color', idleFill);
      await expect(picker).toHaveText('Chats');
      await list.screenshot({ path: testInfo.outputPath('category-pressed.png') });
      await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
      await expect(option).toHaveCSS('background-color', idleFill);
      await expect(picker).toHaveText('Chats');

      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, x: point.x + 2 }] });
      await expect(option).not.toHaveCSS('background-color', idleFill);
      await expect(picker).toHaveText('Chats');
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(picker).toHaveText('Connections');
      await expect(list).toBeHidden();
    } finally {
      await session.detach();
    }
  });

  test('switches by touch only after confirming a dirty editor', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await login(page);
    const picker = await selectLibraryCategory(page, 'Personas');
    const list = page.getByRole('listbox', { name: 'Library categories' });
    await page.getByRole('button', { name: 'New persona', exact: true }).tap();
    const draft = page.getByLabel('Persona description');
    await draft.fill('Unsaved on the phone.');
    const revision = (await library(page)).revision;

    await picker.tap();
    await page.touchscreen.tap(2, 75);
    await expect(list).toBeHidden();
    await expect(draft).toHaveValue('Unsaved on the phone.');

    await picker.tap();
    await list.getByRole('option', { name: 'Connections', exact: true }).tap();
    const confirmation = page.getByRole('dialog', { name: 'Leave editor?' });
    await expect(confirmation).toBeVisible();
    await expect(list).toBeHidden();
    await expect(picker).toHaveText('Personas');
    await confirmation.getByRole('button', { name: 'Leave editor', exact: true }).tap();
    await expect(picker).toHaveText('Connections');
    await expect(page.getByRole('button', { name: 'New Connection', exact: true })).toBeVisible();
    await expect(draft).toHaveCount(0);
    expect((await library(page)).revision).toBe(revision);
  });
});

test('Libraries reopens the last category and new Connections reserve 8,196 output tokens', async ({ page }) => {
  await login(page);
  await openBlankChatFixture(page);
  await openNewChatSettings(page);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await navigateWorkspace(page, 'Libraries');
  await page.getByRole('navigation', { name: 'Library categories' }).getByRole('button', { name: 'Connections', exact: true }).click();
  await page.getByRole('button', { name: 'New Connection', exact: true }).click();
  await expect(page.getByLabel('Reserved output tokens', { exact: true })).toHaveValue('8196');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await navigateWorkspace(page, 'Story');
  await navigateWorkspace(page, 'Libraries');
  await expect(page.getByRole('navigation', { name: 'Library categories' }).getByRole('button', { name: 'Connections', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await navigateWorkspace(page, 'Libraries');
  await expect(page.getByRole('navigation', { name: 'Library categories' }).getByRole('button', { name: 'Connections', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

for (const width of [1280, 820, 800, 390, 320]) {
  test(`keeps Save and Cancel available while scrolling every library editor at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 820 ? 500 : 900 });
    await login(page);
    const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
    const fixtures: { kind: LibraryKind; category: string; data: object }[] = [
      { kind: 'personas', category: 'Personas', data: { description: 'A patient keeper.' } },
      { kind: 'characters', category: 'Characters', data: { description: 'The keeper waits.', personality: '', scenario: '', first_mes: '', mes_example: '' } },
      { kind: 'lorebooks', category: 'Lorebooks', data: newLorebook() },
      { kind: 'prompts', category: 'Prompts', data: defaultPrompt },
      { kind: 'connections', category: 'Connections', data: { endpoint, model: 'mock', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {} } },
      { kind: 'contexts', category: 'Memory presets', data: defaultContextPreset },
    ];
    for (const fixture of fixtures) {
      const name = `Sidebar editor ${fixture.kind} ${width}`;
      await addRecord(page, fixture.kind, { ...fixture.data, name });
      await selectLibraryCategory(page, fixture.category);
      const content = page.getByRole('region', { name: fixture.category, exact: true });
      const article = () => content.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
      await article().getByRole('heading').getByRole('button').click();
      const actions = page.getByRole('group', { name: 'Editor actions', exact: true });
      const save = actions.getByRole('button', { name: 'Save', exact: true });
      const close = actions.getByRole('button', { name: 'Cancel', exact: true });
      await expect(save).toBeInViewport();
      await expect(close).toBeInViewport();
      const saveBounds = await save.boundingBox(), closeBounds = await close.boundingBox();
      if (!saveBounds || !closeBounds) throw new Error('Missing editor actions');
      if (width > 800) {
        const sidebar = await page.locator('.library-sidebar').boundingBox();
        if (!sidebar) throw new Error('Missing library sidebar');
        expect(saveBounds.x).toBeGreaterThanOrEqual(sidebar.x);
        expect(saveBounds.x + saveBounds.width).toBeLessThanOrEqual(sidebar.x + sidebar.width);
        expect(closeBounds.x).toBe(saveBounds.x);
        expect(closeBounds.y).toBeGreaterThanOrEqual(saveBounds.y + saveBounds.height);
        await expect(save).toHaveText('Save');
      } else {
        const heading = await content.getByRole('combobox', { name: 'Library categories' }).boundingBox();
        if (!heading) throw new Error('Missing library category heading');
        expect(saveBounds.y).toBeLessThan(heading.y + heading.height);
        expect(saveBounds.y + saveBounds.height).toBeGreaterThan(heading.y);
        expect(saveBounds.x).toBeGreaterThanOrEqual(heading.x + heading.width);
        expect(closeBounds.x).toBeGreaterThanOrEqual(saveBounds.x + saveBounds.width);
        expect(closeBounds.y).toBe(saveBounds.y);
        expect(closeBounds.x + closeBounds.width).toBeGreaterThan(width - 40);
        expect(saveBounds.width).toBe(44);
        expect(saveBounds.height).toBe(44);
        await expect(save.locator('svg')).toBeVisible();
        await expect(close.locator('svg')).toBeVisible();
        await expect(save.locator('span')).toBeHidden();
        await expect(close.locator('span')).toBeHidden();
      }
      // Phone actions travel from the heading row to the top, then stay reachable.
      const scroller = width > 800 ? content : page.locator('main.library-layout');
      await scroller.evaluate(element => element.scrollTo(0, element.scrollHeight));
      if (fixture.kind === 'characters') expect(await scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
      await expect(save).toBeInViewport();
      await expect(close).toBeInViewport();
      const scrolledBounds = await save.boundingBox();
      if (!scrolledBounds) throw new Error('Missing scrolled Save action');
      if (width > 800) {
        expect(scrolledBounds).toEqual(saveBounds);
      } else {
        expect(scrolledBounds.y).toBeLessThanOrEqual(saveBounds.y);
        if (fixture.kind === 'characters') {
          expect(scrolledBounds.y).toBeLessThan(saveBounds.y);
          await scroller.evaluate(element => { element.scrollTop -= 40; });
          expect(await save.boundingBox()).toEqual(scrolledBounds);
        }
      }
      await page.screenshot({ path: testInfo.outputPath(`scrolled-${fixture.kind}.png`), animations: 'disabled' });
      await save.focus();
      await page.keyboard.press('Tab');
      await expect(close).toBeFocused();
      const nameInput = content.getByLabel(fixture.kind === 'lorebooks' ? 'Book name' : 'Name', { exact: true });
      // Save retains native required-field validation.
      await nameInput.fill('');
      const before = await library(page);
      await save.click();
      expect((await library(page)).revision).toBe(before.revision);
      expect(await nameInput.evaluate(element => element instanceof HTMLInputElement && element.validity.valueMissing)).toBe(true);
      await nameInput.fill(`${name} saved`);
      await save.click();
      await expect(content.getByRole('heading', { name: `${name} saved`, exact: true })).toBeVisible();
      expect((await library(page))[fixture.kind].some(record => record.name === `${name} saved`)).toBe(true);
      await content.getByRole('article').filter({ has: page.getByRole('heading', { name: `${name} saved`, exact: true }) }).getByRole('heading').getByRole('button').click();
      await nameInput.fill('Discard this sidebar draft');
      await actions.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`sidebar-${fixture.kind}.png`), animations: 'disabled' });
      await close.click();
      await confirmLeaveEditor(page);
      await expect(actions).toHaveCount(0);
      expect((await library(page))[fixture.kind].some(record => record.name === 'Discard this sidebar draft')).toBe(false);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  });
}

test('preserves an editor draft across layout changes and submits from the keyboard', async ({ page }) => {
  await login(page);
  await page.getByRole('button', { name: 'Personas', exact: true }).click();
  await page.getByRole('button', { name: 'New persona', exact: true }).click();
  const name = 'Responsive keyboard persona';
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Persona description').fill('This draft survives changing the layout.');
  for (const width of [1280, 390, 820]) {
    await page.setViewportSize({ width, height: 700 });
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue(name);
    await expect(page.getByLabel('Persona description')).toHaveValue('This draft survives changing the layout.');
    await expect(page.getByRole('group', { name: 'Editor actions', exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeInViewport();
  }
  await page.getByRole('button', { name: 'Save', exact: true }).press('Enter');
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  expect((await library(page)).personas.find(record => record.name === name)?.description).toBe('This draft survives changing the layout.');
});

test('fits loaded multiline text, preserves manual sizing while typing and remeasures newly opened fields', async ({ page }, testInfo) => {
  await login(page);
  const longText = 'An observatory keeper remembers the stars.\n'.repeat(100);
  const mediumText = Array.from({ length: 8 }, (_, index) => `Line ${index + 1}`).join('\n');
  const character = { name: 'Sized character editor', titleComment: 'Night watch', description: longText, personality: '', scenario: 'A quiet night.', first_mes: '', mes_example: '', alternate_greetings: [longText] };
  await addRecord(page, 'characters', character);
  await addRecord(page, 'personas', { name: 'Sized persona editor', description: mediumText });
  await addRecord(page, 'lorebooks', { ...newLorebook(), name: 'Sized lorebook editor', entries: [{ ...newLoreEntry('sized-long-entry'), name: 'Long entry', content: longText }, { ...newLoreEntry('sized-short-entry'), name: 'Short entry', content: 'A small memory.' }] });
  await addRecord(page, 'prompts', { ...defaultPrompt, name: 'Sized prompt editor', blocks: [{ id: 'sized-text', name: 'Long prose', enabled: true, kind: 'text', role: 'system', text: longText }] });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await selectLibraryCategory(page, 'Characters');
    await page.getByRole('button', { name: 'Sized character editor — Night watch', exact: true }).click();
    const description = page.getByLabel('Character description', { exact: true });
    const measure = () => description.evaluate(element => ({ height: element.getBoundingClientRect().height, base: parseFloat(getComputedStyle(element).minHeight) }));
    const loaded = await measure();
    expect(loaded.height).toBe(loaded.base * 4);
    for (const label of ['Personality', 'Scenario']) {
      const field = page.getByLabel(label, { exact: true });
      expect(await field.evaluate(element => element.getBoundingClientRect().height)).toBe(loaded.base);
    }
    const name = await page.getByLabel('Name', { exact: true }).boundingBox(), title = await page.getByLabel('Title / comment', { exact: true }).boundingBox();
    if (!name || !title) throw new Error('Missing character identity fields');
    if (width > 800) expect(title.y).toBe(name.y);
    const pictureEditor = page.getByRole('region', { name: 'Character picture', exact: true });
    const picture = await pictureEditor.locator('.picture-square').boundingBox();
    const choosePicture = await pictureEditor.getByRole('button', { name: 'Choose picture', exact: true }).boundingBox();
    const help = await pictureEditor.getByText(/PNG, JPEG or WebP/).boundingBox();
    if (!picture || !choosePicture || !help) throw new Error('Missing picture controls');
    expect(picture.width).toBe(144);
    expect(picture.height).toBe(picture.width);
    expect(help.x).toBeGreaterThan(picture.x + picture.width);
    if (width === 390) expect(choosePicture.y).toBeGreaterThan(picture.y + picture.height);
    else expect(choosePicture.x).toBe(help.x);
    expect(choosePicture.y).toBeGreaterThanOrEqual(help.y + help.height);
    await page.getByRole('tab', { name: 'Greetings', exact: true }).click();
    const greetingGroup = page.getByRole('group', { name: 'Alternate greetings', exact: true });
    const groupBounds = await greetingGroup.boundingBox();
    const addBounds = await greetingGroup.getByRole('button', { name: 'Add alternate greeting', exact: true }).boundingBox();
    if (!groupBounds || !addBounds) throw new Error('Missing greeting controls');
    expect(Math.abs(groupBounds.x + groupBounds.width / 2 - addBounds.x - addBounds.width / 2)).toBeLessThanOrEqual(1);
    const greeting = page.getByLabel('Alternate greeting 1', { exact: true });
    const remove = page.getByRole('button', { name: 'Remove alternate greeting 1', exact: true });
    const greetingBounds = await greeting.boundingBox(), removeBounds = await remove.boundingBox();
    if (!greetingBounds || !removeBounds) throw new Error('Missing alternate greeting controls');
    expect(Math.abs(greetingBounds.x + greetingBounds.width - removeBounds.x - removeBounds.width)).toBeLessThanOrEqual(1);
    await page.getByRole('tab', { name: 'Profile', exact: true }).click();
    // A user's resize and subsequent typing must not snap back to the initial cap.
    await description.evaluate(element => { element.style.height = '510px'; });
    await description.fill(longText + 'A new line.');
    expect((await measure()).height).toBe(510);
    await page.getByRole('tab', { name: 'Greetings', exact: true }).click();
    await expect(greeting).toBeVisible();
    await page.getByRole('tab', { name: 'Profile', exact: true }).click();
    await expect(description).toBeVisible();
    expect((await measure()).height).toBe(510);
    await page.getByLabel('Name', { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`character-editor-${width}.png`), animations: 'disabled' });
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await confirmLeaveEditor(page);
    await page.getByRole('button', { name: 'Sized character editor — Night watch', exact: true }).click();
    expect((await measure()).height).toBe(loaded.base * 4);
    await expect(description).toHaveValue(longText);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();

    await selectLibraryCategory(page, 'Personas');
    await page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Sized persona editor', exact: true }) }).getByRole('heading').getByRole('button').click();
    const medium = await page.getByLabel('Persona description').evaluate(element => ({ height: element.getBoundingClientRect().height, base: parseFloat(getComputedStyle(element).minHeight), fits: element.scrollHeight <= element.clientHeight }));
    expect(medium.height).toBeGreaterThan(medium.base);
    expect(medium.height).toBeLessThan(medium.base * 4);
    expect(medium.fits).toBe(true);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();

    await selectLibraryCategory(page, 'Lorebooks');
    await page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Sized lorebook editor', exact: true }) }).getByRole('heading').getByRole('button').click();
    const lore = page.getByLabel('Lore content', { exact: true });
    const longLore = await lore.evaluate(element => ({ height: element.getBoundingClientRect().height, base: parseFloat(getComputedStyle(element).minHeight) }));
    expect(longLore.height).toBe(longLore.base * 4);
    await page.getByRole('group', { name: 'Lorebook entries', exact: true }).getByRole('button', { name: /^Short entry/ }).click();
    expect(await lore.evaluate(element => element.scrollHeight <= element.clientHeight)).toBe(true);
    expect(await lore.evaluate(element => element.getBoundingClientRect().height)).toBe(longLore.base);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();

    await selectLibraryCategory(page, 'Prompts');
    await page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Sized prompt editor', exact: true }) }).getByRole('heading').getByRole('button').click();
    await page.getByRole('button', { name: /\bExpand block 1$/ }).click();
    expect(await page.getByRole('textbox', { name: 'Block text', exact: true }).evaluate(element => element.getBoundingClientRect().height >= parseFloat(getComputedStyle(element).minHeight) * 4)).toBe(true);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
});

test('keeps vertical library navigation beside a scrolling list and preserves failed editing drafts', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page);
  const categories = page.getByRole('navigation', { name: 'Library categories' });
  const actions = ['New chat', 'New character', 'New persona', 'New lorebook', 'New prompt', 'New Connection', 'New memory preset'];
  await expect(categories.getByRole('button')).toHaveText(categoryNames);
  const positions = await categories.getByRole('button').evaluateAll(buttons => buttons.map(button => {
    const { x, y, width, height } = button.getBoundingClientRect();
    return { x, y, width, height };
  }));
  expect(positions).toHaveLength(categoryNames.length);
  for (let index = 1; index < positions.length; index++) {
    expect(positions[index].x).toBe(positions[0].x);
    expect(positions[index].y).toBeGreaterThanOrEqual(positions[index - 1].y + positions[index - 1].height);
  }
  for (const [index, name] of categoryNames.entries()) {
    const category = categories.getByRole('button', { name, exact: true });
    await category.focus();
    await category.press('Enter');
    await expect(category).toHaveAttribute('aria-pressed', 'true');
    const content = page.getByRole('region', { name, exact: true });
    await expect(content.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
    await expect(content.getByRole('button', { name: actions[index], exact: true })).toBeVisible();
    await expect(categories.locator('[aria-pressed=true]')).toHaveCount(1);
  }
  await categories.getByRole('button', { name: 'Personas', exact: true }).click();
  await page.getByRole('button', { name: 'New persona', exact: true }).click();
  const content = page.getByRole('region', { name: 'Personas', exact: true });
  await content.getByLabel('Name', { exact: true }).fill('Library layout persona');
  await content.getByLabel('Persona description').fill('A patient observatory keeper.');
  await page.route('**/api/library', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ message: 'Synthetic library save conflict' }) })
    : route.continue());
  await page.getByRole('group', { name: 'Editor actions', exact: true }).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Synthetic library save conflict');
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(content.getByLabel('Name', { exact: true })).toHaveValue('Library layout persona');
  await expect(content.getByLabel('Persona description')).toHaveValue('A patient observatory keeper.');
  expect((await library(page)).personas.some(persona => persona.name === 'Library layout persona')).toBe(false);
  await page.unroute('**/api/library');
  await page.getByRole('group', { name: 'Editor actions', exact: true }).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(content.getByRole('heading', { name: 'Library layout persona', exact: true })).toBeVisible();
  expect((await library(page)).personas.find(persona => persona.name === 'Library layout persona')?.description).toBe('A patient observatory keeper.');

  for (let index = 0; index < 12; index++) {
    for (const kind of ['personas', 'characters']) {
      const response = await page.request.post('/api/library', {
        headers: { Origin: 'http://127.0.0.1:4173' },
        data: {
          revision: (await library(page)).revision,
          kind,
          data: {
            name: `Scrolling layout ${kind} ${index}`,
            description: 'A synthetic library entry.',
            ...(kind === 'characters' ? { personality: '', scenario: '', first_mes: '', mes_example: '' } : {}),
          },
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
    }
  }
  await page.reload();
  await navigateWorkspace(page, 'Libraries');
  await categories.getByRole('button', { name: 'Personas', exact: true }).click();
  const panel = await content.boundingBox(), navigation = await categories.boundingBox();
  if (!panel || !navigation) throw new Error('Missing library workspace');
  expect(panel.x).toBeGreaterThanOrEqual(navigation.x + navigation.width);
  expect(panel.width).toBeGreaterThan(navigation.width * 2);
  await page.screenshot({ path: testInfo.outputPath('libraries-desktop.png'), animations: 'disabled' });
  await content.getByRole('article').last().scrollIntoViewIfNeeded();
  await expect(categories.getByRole('button', { name: 'Chats', exact: true })).toBeInViewport();
  await expect(categories.getByRole('button', { name: 'Memory presets', exact: true })).toBeInViewport();
  await categories.getByRole('button', { name: 'Characters', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Characters', exact: true }).getByRole('heading', { level: 1, name: 'Characters', exact: true })).toBeInViewport();
  await categories.getByRole('button', { name: 'Chats', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Chats', exact: true }).getByRole('button', { name: 'New chat', exact: true })).toBeVisible();
});

test('keeps every category and the library editors usable on narrow screens', async ({ page }, testInfo) => {
  await login(page);
  const categories = page.getByRole('navigation', { name: 'Library categories' });
  const picker = page.getByRole('combobox', { name: 'Library categories', exact: true });
  const list = page.getByRole('listbox', { name: 'Library categories', exact: true });
  for (const width of [800, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(categories).toBeHidden();
    await expect(picker).toBeInViewport();
    await expect(list).toBeHidden();
    for (const name of categoryNames) {
      await picker.click();
      await expect(list.getByRole('option')).toHaveText(categoryNames);
      await expect(list.getByRole('option', { selected: true })).toHaveText(await picker.innerText());
      await list.getByRole('option', { name, exact: true }).click();
      await expect(list).toBeHidden();
      await expect(picker).toHaveText(name);
      await expect(page.getByRole('region', { name, exact: true }).getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await selectLibraryCategory(page, 'Personas');
    const content = page.getByRole('region', { name: 'Personas', exact: true });
    await expect(content.getByRole('button', { name: 'New persona', exact: true })).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath(`libraries-phone-${width}.png`), animations: 'disabled' });
    await content.getByRole('button', { name: 'New persona', exact: true }).click();
    await content.getByLabel('Name', { exact: true }).fill('Unsaved phone persona');
    await content.getByLabel('Persona description').fill('A recoverable editing draft.');
    await page.getByRole('group', { name: 'Editor actions', exact: true }).getByRole('button', { name: 'Save', exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByRole('group', { name: 'Editor actions', exact: true }).getByRole('button', { name: 'Save', exact: true })).toBeInViewport();
    expect(await content.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.getByRole('group', { name: 'Editor actions', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click();
    await confirmLeaveEditor(page);
  }
});

test('fits library editors within their forms at desktop and phone widths', async ({ page }, testInfo) => {
  await login(page);
  for (const width of [1024, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, action] of [['Prompts', 'New prompt'], ['Connections', 'New Connection'], ['Memory presets', 'New memory preset'], ['Characters', 'New character'], ['Lorebooks', 'New lorebook']]) {
      await selectLibraryCategory(page, name);
      const content = page.getByRole('region', { name, exact: true });
      await content.getByRole('button', { name: action, exact: true }).click();
      await expect(content.getByLabel(name === 'Lorebooks' ? 'Book name' : 'Name', { exact: true })).toBeVisible();
      expect(await content.evaluate(element => element.scrollWidth <= element.clientWidth), `${name} editor at ${width}px`).toBe(true);
      expect(await content.locator('form').evaluate(element => element.scrollWidth <= element.clientWidth), `${name} form at ${width}px`).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`libraries-${name}-${width}.png`), animations: 'disabled' });
      await page.getByRole('group', { name: 'Editor actions', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click();
    }
  }
});

test('opens the phone category picker over the list in every theme', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  const picker = await selectLibraryCategory(page, 'Prompts');
  const list = page.getByRole('listbox', { name: 'Library categories' });
  const firstRecord = page.getByRole('region', { name: 'Prompts', exact: true })
    .getByRole('article').first().getByRole('heading').getByRole('button');
  const path = '/api/application/appearance';
  const readAppearance = async () => appearanceStatusSchema.parse(await page.request.get(path).then(response => response.json()));
  const initial = await readAppearance();
  async function setTheme(theme: typeof initial.settings.theme) {
    const appearance = await readAppearance();
    const response = await page.request.put(path, { headers: { Origin: 'http://127.0.0.1:4173' }, data: {
      revision: appearance.revision, settings: { ...appearance.settings, theme },
    } });
    expect(response.ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  }
  try {
    for (const theme of themeSchema.options) {
      await setTheme(theme);
      await page.setViewportSize({ width: 801, height: 844 });
      await expect(picker).toBeHidden();
      await expect(page.getByRole('navigation', { name: 'Library categories' }).getByRole('button', { name: 'Prompts', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await page.screenshot({ path: testInfo.outputPath(`library-desktop-${theme}.png`), animations: 'disabled' });
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(firstRecord).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath(`library-picker-closed-${theme}.png`), animations: 'disabled' });
      const recordPosition = await firstRecord.boundingBox();
      await picker.click();
      await expect(list.getByRole('option', { name: 'Memory presets' })).toBeInViewport({ ratio: 1 });
      expect(await firstRecord.boundingBox()).toEqual(recordPosition);
      const bounds = await list.boundingBox();
      if (!bounds) throw new Error('Missing category list');
      expect(bounds.x).toBeGreaterThan(0);
      expect(bounds.x + bounds.width).toBeLessThan(390);
      await page.screenshot({ path: testInfo.outputPath(`library-picker-open-${theme}.png`), animations: 'disabled' });
      await page.getByRole('searchbox', { name: 'Search prompts' }).evaluate(element => element.focus());
      await expect(list).toBeHidden();
    }
  } finally {
    await setTheme(initial.settings.theme);
  }
});

test('supports keyboard selection, short viewports and category restoration on phones', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 370 });
  await login(page);
  const picker = await selectLibraryCategory(page, 'Chats');
  const list = page.getByRole('listbox', { name: 'Library categories' });
  await picker.focus();
  await page.keyboard.press('Enter');
  await expect(list.getByRole('option', { selected: true })).toHaveText('Chats');
  const characters = list.getByRole('option', { name: 'Characters', exact: true });
  const idleFill = await characters.evaluate(element => getComputedStyle(element).backgroundColor);
  await characters.hover();
  await expect(characters).not.toHaveCSS('background-color', idleFill);
  await page.keyboard.press('Escape');
  await expect(picker).toBeFocused();
  await expect(list).toBeHidden();

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  const contexts = list.getByRole('option', { name: 'Memory presets' });
  await expect(contexts).toBeInViewport({ ratio: 1 });
  expect(await list.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press('Enter');
  await expect(list).toBeHidden();
  await expect(picker).toHaveText('Memory presets');
  await expect(picker).toBeFocused();
  await expect(page.getByRole('searchbox', { name: 'Search memory presets' })).toBeInViewport();

  await page.reload();
  await navigateWorkspace(page, 'Libraries');
  await expect(picker).toHaveText('Memory presets');
  await picker.click();
  await expect(list).toBeVisible();
  await page.setViewportSize({ width: 801, height: 620 });
  await expect(list).toBeHidden();
  await page.setViewportSize({ width: 320, height: 400 });
  await expect(picker).toHaveAttribute('aria-expanded', 'false');
});

test('restores the prompt list position after saving or discarding edits', async ({ page }) => {
  await login(page);
  for (let index = 0; index < 16; index++) {
    await addRecord(page, 'prompts', { ...defaultPrompt, name: `Scroll position prompt ${index}` });
  }
  await page.getByRole('button', { name: 'Prompts', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Prompts', exact: true });
  const search = panel.getByRole('searchbox');
  await search.fill('Scroll position prompt');
  await expect(panel.getByRole('article')).toHaveCount(16);
  const edit = panel.getByRole('button', { name: 'Scroll position prompt 7', exact: true });
  const actions = page.getByRole('group', { name: 'Editor actions', exact: true });

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const scroller = width > 800 ? panel : page.locator('main.library-layout');
    const scrollTop = () => scroller.evaluate(element => element.scrollTop);
    for (const action of ['Save', 'Cancel']) {
      // Center the target card below the sticky toolbar at both viewport widths.
      await edit.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const listPosition = await scrollTop();
      expect(listPosition).toBeGreaterThan(0);
      await edit.click();
      for (let index = 1; index <= 6; index++) {
        await panel.getByRole('button', { name: new RegExp(`Expand block ${index}$`) }).click();
      }
      await panel.getByRole('textbox', { name: 'Fallback text' }).last().fill(`${action} while scrolled down at ${width}px.`);
      await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
      expect(await scrollTop()).toBeGreaterThan(0);
      await actions.getByRole('button', { name: action, exact: true }).click();
      if (action === 'Cancel') await confirmLeaveEditor(page);
      await expect(search).toHaveValue('Scroll position prompt');
      await expect.poll(scrollTop).toBe(listPosition);
      await expect(edit).toBeInViewport();
    }
  }
});


test('sizes Delete consistently for standard and custom prompt cards at desktop and phone widths', async ({ page }, testInfo) => {
  await login(page);
  await addRecord(page, 'prompts', { ...defaultPrompt, name: 'Aligned prompt actions' });
  await page.getByRole('button', { name: 'Prompts', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Prompts', exact: true });
  const builtIn = panel.getByRole('article').filter({ has: page.getByRole('heading', { name: defaultPrompt.name, exact: true }) });
  const custom = panel.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Aligned prompt actions', exact: true }) });
  for (const width of [1440, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    const standardDelete = (await openLibraryActions(page, builtIn)).getByRole('menuitem', { name: 'Delete', exact: true });
    const standardSize = await standardDelete.evaluate(element => ({ width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height }));
    await page.keyboard.press('Escape');
    const remove = (await openLibraryActions(page, custom)).getByRole('menuitem', { name: 'Delete', exact: true });
    const deleteSize = await remove.evaluate(element => ({ width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height }));
    expect(standardSize).toEqual(deleteSize);
    await page.keyboard.press('Escape');
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await builtIn.screenshot({ path: testInfo.outputPath(`default-prompt-${width}.png`) });
    await custom.screenshot({ path: testInfo.outputPath(`prompt-actions-${width}.png`) });
  }
});


test('restores a customized standard memory preset from Settings and preserves a custom preset', async ({ page }, testInfo) => {
  await login(page);
  await addRecord(page, 'contexts', { ...defaultContextPreset, name: 'Independent context actions' });
  const saved = (await library(page)).contexts.find(item => item.id === 'default-context');
  expect(saved).toBeDefined();
  const update = await page.request.put('/api/library/default-context', {
    headers: { Origin: 'http://127.0.0.1:4173' },
    data: { kind: 'contexts', revision: (await library(page)).revision, data: { ...defaultContextPreset, name: 'Customized context', minTail: 23 } },
  });
  expect(update.ok()).toBe(true);
  await page.getByRole('button', { name: 'Memory presets', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Memory presets', exact: true });
  const builtIn = panel.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Customized context', exact: true }) });
  const custom = panel.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Independent context actions', exact: true }) });
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    const size = async (card: typeof builtIn, name: string) => {
      const action = (await openLibraryActions(page, card)).getByRole('menuitem', { name, exact: true });
      const measured = await action.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
      });
      await page.keyboard.press('Escape');
      return measured;
    };
    expect(await size(builtIn, 'Delete')).toEqual(await size(custom, 'Delete'));
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await builtIn.screenshot({ path: testInfo.outputPath(`context-reset-${width}.png`) });
  }
  await navigateWorkspace(page, 'Settings');
  const restore = page.getByRole('button', { name: 'Restore standard presets', exact: true });
  await restore.click();
  await expect(page.getByRole('dialog')).toContainText('Edits to standard presets will be lost');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await library(page)).contexts.find(item => item.id === 'default-context')?.minTail).toBe(23);
  await restore.click();
  const restoredPresets = page.waitForResponse(response => response.url().endsWith('/api/library/builtin/restore') && response.ok());
  await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click();
  await restoredPresets;
  await navigateWorkspace(page, 'Libraries');
  await expect(panel.getByRole('heading', { name: defaultContextPreset.name, exact: true })).toBeVisible();
  const reset = (await library(page)).contexts.find(item => item.id === 'default-context');
  expect(reset).toEqual({ ...russianContextPreset, id: 'default-context', revision: reset?.revision });
  await expect(custom).toBeVisible();
});

test('keeps both memory preset tabs readable across themes and panel widths', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.goto('/');
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.getByLabel('Пароль владельца').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Создать учётную запись владельца' : 'Войти', exact: true }).click();
  await navigateWorkspace(page, 'Библиотека');
  const presetName = 'Эпистемика 1.5-RU · Макет';
  const connectionName = 'Long-form narrative continuity editor';
  const modelName = 'synthetic-summary-with-an-extended-model-identifier';
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  await addRecord(page, 'connections', {
    name: connectionName, model: modelName, endpoint, contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {},
  });
  await addRecord(page, 'contexts', { ...defaultContextPreset, name: presetName });
  await page.getByRole('button', { name: 'Пресеты памяти', exact: true }).click();
  await page.getByRole('button', { name: presetName, exact: true }).click();
  const memory = page.getByRole('tab', { name: 'Настройки памяти', exact: true });
  const settings = page.getByRole('tabpanel', { name: 'Настройки памяти', exact: true });
  const prompts = page.getByRole('tab', { name: 'Промпты', exact: true });
  const name = page.getByRole('textbox', { name: 'Имя', exact: true });
  const connection = page.getByRole('combobox', { name: 'Подключение для сводок', exact: true });
  const shortHeight = (await connection.boundingBox())?.height;
  await connection.click();
  await page.getByRole('option', { name: `${connectionName} — ${modelName}`, exact: true }).click();
  expect((await connection.boundingBox())?.height).toBe(shortHeight);
  const path = '/api/application/appearance';
  const readAppearance = async () => appearanceStatusSchema.parse(await page.request.get(path).then(response => response.json()));
  const original = await readAppearance();
  async function setTheme(theme: typeof original.settings.theme) {
    const appearance = await readAppearance();
    const response = await page.request.put(path, { headers: { Origin: new URL(page.url()).origin }, data: {
      revision: appearance.revision, settings: { ...appearance.settings, theme },
    } });
    expect(response.ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  }
  try {
    for (const theme of themeSchema.options) {
      await setTheme(theme);
      for (const width of [1440, 801, 800, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await memory.click();
        await expect(settings.getByRole('textbox')).toHaveCount(4);
        await expect(settings.getByRole('slider')).toHaveCount(2);
        const title = await name.boundingBox(), model = await connection.boundingBox();
        if (!title || !model) throw new Error('Missing memory preset identity');
        if (width >= 1440) expect(model.x).toBeGreaterThanOrEqual(title.x + title.width);
        if (width <= 390) expect(model.y).toBeGreaterThanOrEqual(title.y + title.height);
        const form = page.locator('form').filter({ has: memory });
        expect(await form.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        if (width === 1440 || width === 390) await page.screenshot({ path: testInfo.outputPath(`memory-${theme}-${width}.png`) });
        await prompts.click();
        await expect(page.getByRole('textbox', { name: 'Промпт сводки первого уровня' })).toHaveValue(defaultContextPreset.extractionPrompt);
        expect(await form.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        if (width === 1440 || width === 390) await page.screenshot({ path: testInfo.outputPath(`prompts-${theme}-${width}.png`) });
      }
    }
  } finally { await setTheme(original.settings.theme); }
});
