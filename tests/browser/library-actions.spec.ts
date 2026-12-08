import { navigateWorkspace } from './workspace-navigation';
import { openLibraryActions, selectLibraryCategory } from './library-card-helpers';
import { expect, type Locator } from '@playwright/test';
import { themeSchema } from '../../src/shared/appearance';
import { defaultPrompt, type LibrarySnapshot } from '../../src/shared/library';
import { defaultContextPreset } from '../../src/shared/context';
import { newLorebook } from '../../src/shared/lorebook';
import { test } from './appearance-test';
import { test as isolatedTest } from './isolated-app';

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Control has no bounds');
  return box;
}

test('compact card actions center on two lines and keep their insets as cards grow', async ({ page, setAppearance }, testInfo) => {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();

  const connection = { endpoint: 'http://127.0.0.1:9999/v1', contextWindow: 10000, maxOutputTokens: 1000, customParameters: {} };
  const groups = [
    { category: 'Connections', kind: 'connections', records: [
      { ...connection, name: 'Short model', model: 'synthetic-model' },
      { ...connection, name: 'Long model', model: 'synthetic-model-'.repeat(12) },
    ], actions: [/^Actions for /, /^Set .* default/] },
    { category: 'Lorebooks', kind: 'lorebooks', records: [
      { ...newLorebook(), name: 'Short lore' },
      { ...newLorebook(), name: 'Long lore', description: 'The ferry arrives at dawn.\nThe captain guards the key.' },
    ], actions: [/^Actions for /] },
  ];
  for (const { kind, records } of groups) {
    for (const data of records) {
      const { revision }: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
      const response = await page.request.post('/api/library', {
        headers: { Origin: 'http://127.0.0.1:4173' }, data: { kind, revision, data },
      });
      expect(response.ok(), await response.text()).toBe(true);
    }
  }

  await navigateWorkspace(page, 'Libraries');
  for (const theme of themeSchema.options) {
    await setAppearance({ theme });
    for (const width of [1280, 801, 800, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      for (const { category, kind, records, actions } of groups) {
        await selectLibraryCategory(page, category);
        const panel = page.getByRole('region', { name: category, exact: true });
        const cards = records.map(({ name }) => panel.getByRole('article').filter({
          has: page.getByRole('heading', { name, exact: true }),
        }));
        const [short, tall] = await Promise.all(cards.map(bounds));
        expect(tall.height).toBeGreaterThan(short.height);
        for (const name of actions) {
          const [shortButton, tallButton] = await Promise.all(cards.map(card => bounds(card.getByRole('button', { name }))));
          const shortTop = shortButton.y - short.y;
          expect(shortTop, `${category} action center at ${width}px`).toBeCloseTo((short.height - shortButton.height) / 2, 0);
          expect(tallButton.y - tall.y).toBeCloseTo(shortTop, 0);
          expect(tall.x + tall.width - tallButton.x - tallButton.width)
            .toBeCloseTo(short.x + short.width - shortButton.x - shortButton.width, 0);
        }
        if ([1280, 390].includes(width)) {
          await panel.locator('.library-list').screenshot({ path: testInfo.outputPath(`${kind}-${theme}-${width}.png`) });
        }
      }
    }
  }
});

const libraryLayoutWidths = {
  desktop: [1280, 1024, 820, 801],
  phone: [800, 600, 570, 540, 390, 320],
};

for (const [layout, widths] of Object.entries(libraryLayoutWidths)) {
  isolatedTest(`library creation and import stay readable as category headers reflow on ${layout}`, async ({ page, browserApp }, testInfo) => {
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
    await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
    const fixtures = [
      { kind: 'personas', category: 'Personas', data: { description: 'Long preview. '.repeat(30) } },
      { kind: 'characters', category: 'Characters', data: { description: 'Long preview. '.repeat(30), personality: '', scenario: '', first_mes: '', mes_example: '' } },
      { kind: 'lorebooks', category: 'Lorebooks', data: newLorebook() },
      { kind: 'prompts', category: 'Prompts', data: defaultPrompt },
      { kind: 'connections', category: 'Connections', data: { endpoint: 'http://127.0.0.1:9999/v1', model: 'synthetic-model', contextWindow: 10000, maxOutputTokens: 1000, customParameters: {} } },
      { kind: 'contexts', category: 'Memory presets', data: defaultContextPreset },
    ];
    for (const fixture of fixtures) {
      const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
      const response = await page.request.post('/api/library', {
        headers: { Origin: browserApp.url },
        data: { kind: fixture.kind, revision: library.revision, data: { ...fixture.data, name: `Action layout ${fixture.kind} with a long descriptive title` } },
      });
      expect(response.ok(), await response.text()).toBe(true);
    }
    await navigateWorkspace(page, 'Libraries');
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      for (const fixture of fixtures) {
        await selectLibraryCategory(page, fixture.category);
        const panel = page.getByRole('region', { name: fixture.category, exact: true });
        const toolbar = panel.getByRole('group', { name: 'Library actions', exact: true });
        const createButton = toolbar.getByRole('button').filter({ hasText: /^New$/ });
        const importButton = toolbar.getByRole('button').filter({ hasText: /^Import$/ });
        for (const [button, label] of [[createButton, 'New'], [importButton, 'Import']] as const) {
          await expect(button).toBeInViewport({ ratio: 1 });
          const text = button.getByText(label, { exact: true });
          await expect(text).toBeVisible();
          const fits = await text.evaluate(element => {
            const range = document.createRange();
            range.selectNodeContents(element);
            const text = range.getBoundingClientRect();
            const box = element.getBoundingClientRect();
            return text.width > 0 && text.left >= box.left - 1 && text.right <= box.right + 1;
          });
          expect(fits, `${fixture.category} ${label} label at ${width}px`).toBe(true);
        }
        const create = await bounds(createButton);
        const importControl = await bounds(importButton);
        const heading = await bounds(panel.getByRole('heading', { name: fixture.category, exact: true }));
        const search = await bounds(panel.getByRole('searchbox'));
        if (width === 1280 || create.y < heading.y + heading.height) {
          expect(create.y + create.height / 2).toBeCloseTo(heading.y + heading.height / 2, 0);
          expect(create.x).toBeGreaterThan(heading.x + heading.width);
        }
        expect(importControl.y).toBe(create.y);
        expect(importControl.x).toBeGreaterThan(create.x + create.width);
        expect(importControl.width).toBeGreaterThanOrEqual(44);
        expect(create.height).toBeGreaterThanOrEqual(44);
        expect(importControl.height).toBeGreaterThanOrEqual(44);
        expect(search.y).toBeGreaterThanOrEqual(create.y + create.height);
        const card = panel.getByRole('article').filter({ hasText: `Action layout ${fixture.kind} with` });
        await card.scrollIntoViewIfNeeded();
        const title = await bounds(card.getByRole('heading'));
        const titleLineHeight = await card.getByRole('heading').evaluate(element => Number.parseFloat(getComputedStyle(element).lineHeight));
        expect(title.height).toBeLessThanOrEqual(titleLineHeight * 2 + 1);
        if (fixture.kind === 'connections') {
          const cardBox = await bounds(card);
          const description = await bounds(card.locator('.library-card-description'));
          const topInset = title.y - cardBox.y;
          const bottomInset = cardBox.y + cardBox.height - description.y - description.height;
          expect(bottomInset, `${fixture.category} card insets at ${width}px`).toBeCloseTo(topInset, 0);
        }
        const more = await bounds(card.getByRole('button', { name: /^Actions for / }));
        expect(more.height).toBeGreaterThanOrEqual(44);
        expect(Math.abs(more.y - title.y)).toBeLessThanOrEqual(8);
        const menu = await openLibraryActions(page, card);
        const actions = await Promise.all((await menu.getByRole('menuitem').all()).map(bounds));
        expect(actions).toHaveLength(3);
        for (const [index, box] of actions.entries()) {
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
          if (index > 0) {
            expect(box.y).toBeGreaterThanOrEqual(actions[index - 1].y + actions[index - 1].height);
            expect(box.x).toBe(actions[0].x);
            expect(box.width).toBe(actions[0].width);
          }
        }
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
        await expect(card.getByRole('button', { name: /^Actions for / })).not.toBeFocused();
        expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        if (['prompts', 'connections', 'contexts'].includes(fixture.kind)) {
          const bookmark = card.getByRole('button', { name: /^Set .* default/ });
          const bookmarkBox = await bounds(bookmark);
          expect(bookmarkBox.y).toBe(more.y);
        }
        if ([1280, 820, 390, 320].includes(width)) await page.screenshot({ path: testInfo.outputPath(`${fixture.kind}-${width}.png`), animations: 'disabled' });
      }
    }

    if (layout !== 'phone') return;

    // Confirm the relocated bookmark still saves, and card actions remain usable
    // from the keyboard after the sticky header has scrolled into position.
    await page.setViewportSize({ width: 390, height: 844 });
    await selectLibraryCategory(page, 'Prompts');
    const prompt = page.getByRole('article').filter({ hasText: 'Action layout prompts with' });
    const bookmark = prompt.getByRole('button', { name: /^Set .* default/ });
    await bookmark.focus();
    await bookmark.press('Space');
    await expect(prompt.getByRole('button', { name: /^Clear .* default/ })).toHaveAttribute('aria-pressed', 'true');
    const defaults = await page.request.get('/api/application/chat-defaults').then(response => response.json());
    const saved: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
    expect(defaults.settings.prompts).toBe(saved.prompts.find(item => item.name.startsWith('Action layout prompts with'))?.id);
    await prompt.getByRole('button', { name: /^Clear .* default/ }).click();
    await expect(prompt.getByRole('heading').getByRole('button')).toBeEnabled();
    await prompt.getByRole('heading').getByRole('button').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Action layout prompts with a long descriptive title');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  });
}

test('creation controls stay reachable while browsing long lists at desktop and phone sizes', async ({ page }, testInfo) => {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  for (let index = 0; index < 10; index++) {
    const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
    const response = await page.request.post('/api/library', {
      headers: { Origin: 'http://127.0.0.1:4173' },
      data: { kind: 'personas', revision: library.revision, data: { name: `Pinned controls ${index}`, description: 'A synthetic persona.' } },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Personas');
  const panel = page.getByRole('region', { name: 'Personas', exact: true });
  const search = panel.getByRole('searchbox');
  const header = panel.locator('.library-list-header');
  const firstCard = panel.getByRole('article').first();
  await search.fill('Pinned controls');
  for (const width of [1280, 801, 800, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const scroller = width > 800 ? panel : page.locator('main.library-layout');
    await scroller.evaluate(node => { node.scrollTop = 0; });
    const initialSearch = await bounds(search);
    const initialCard = await bounds(firstCard);
    await scroller.evaluate(node => { node.scrollTop = 5; });
    expect(await bounds(search), `search position on first scroll at ${width}px`).toEqual(initialSearch);
    expect((await bounds(firstCard)).y).toBe(initialCard.y - 5);
    expect((await bounds(header)).y).toBe((await bounds(scroller)).y);
  }

  for (const width of [1280, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const scroller = width > 800 ? panel : page.locator('main.library-layout');
    await scroller.evaluate(node => { node.scrollTop = node.scrollHeight; });
    const create = panel.getByRole('button', { name: 'New persona', exact: true });
    await expect(create).toBeInViewport();
    const firstPosition = await bounds(create);
    await scroller.evaluate(node => { node.scrollTop -= 80; });
    expect(await bounds(create)).toEqual(firstPosition);
    const edit = panel.getByRole('article').last().getByRole('heading').getByRole('button');
    await edit.focus();
    const control = await bounds(edit);
    const headerBounds = await bounds(header);
    expect(control.y).toBeGreaterThanOrEqual(headerBounds.y + headerBounds.height);
    await page.screenshot({ path: testInfo.outputPath(`scrolled-${width}.png`), animations: 'disabled' });
    await edit.press('Enter');
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Pinned controls 0');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
});
