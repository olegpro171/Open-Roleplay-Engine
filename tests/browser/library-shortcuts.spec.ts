import { expect, type Locator } from '@playwright/test';
import { themeSchema } from '../../src/shared/appearance';
import { test } from './isolated-app';
import { selectLibraryCategory } from './library-card-helpers';
import { setupScene } from './scene-fixture';
import { navigateWorkspace } from './workspace-navigation';

const sections = [
  ['H', 'Characters'], ['P', 'Personas'], ['L', 'Lorebooks'], ['R', 'Prompts'],
  ['O', 'Connections'], ['M', 'Memory presets'], ['C', 'Chats'],
] as const;

async function hint(locator: Locator, pseudo = '::after') {
  return locator.evaluate((element, selector) => {
    const style = getComputedStyle(element, selector);
    return style.visibility === 'visible' && style.content !== 'none' ? style.content : '';
  }, pseudo);
}

test('compact Library cards align with the controls and show hints in the upper corner', async ({ page }, testInfo) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }));
  const scene = await setupScene(page);
  for (const theme of themeSchema.options) {
    await scene.setTheme(theme);
    await navigateWorkspace(page, 'Libraries');
    for (const [section, title] of [['Connections', 'Opening connection'], ['Characters', 'Mira'], ['Chats', 'The overdue ferry']]) {
      await selectLibraryCategory(page, section);
      const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
      const opener = card.getByRole('button', { name: title, exact: true });
      const controls = page.locator('.library-browse-controls');
      for (const width of [320, 390, 800, 801]) {
        await page.setViewportSize({ width, height: 844 });
        const bounds = await card.boundingBox();
        const controlBounds = await controls.boundingBox();
        if (!bounds || !controlBounds) throw new Error('Missing card or browse controls');
        expect(bounds.x, `${section} card left edge at ${width}px`).toBe(controlBounds.x);
        expect(bounds.x + bounds.width).toBe(controlBounds.x + controlBounds.width);
        expect(await hint(opener, '::before')).toBe('');
        await page.keyboard.down('Shift');
        try {
          expect(await hint(opener, '::before')).toContain('⇧1');
          expect(await card.boundingBox()).toEqual(bounds);
          const hintBox = await opener.evaluate(button => {
            const style = getComputedStyle(button, '::before');
            const card = button.closest('article')!;
            const rect = card.getBoundingClientRect();
            const right = rect.left + card.clientLeft + card.clientWidth - parseFloat(style.right);
            const top = rect.top + card.clientTop + parseFloat(style.top);
            return { left: right - parseFloat(style.width), right, bottom: top + parseFloat(style.height) };
          });
          if (width <= 800) {
            const actionIcon = await card.getByRole('button', { name: `Actions for ${title}`, exact: true }).locator('svg').boundingBox();
            if (!actionIcon) throw new Error('Missing card action icon');
            expect(hintBox.left).toBeGreaterThan(bounds.x + bounds.width / 2);
            expect(hintBox.right).toBeLessThan(bounds.x + bounds.width);
            expect(hintBox.bottom).toBeLessThanOrEqual(actionIcon.y);
          } else {
            expect(hintBox.right).toBeLessThan(bounds.x);
          }
          if ((section === 'Connections' && (width === 390 || width === 801)) || (theme === 'dark' && width === 390)) {
            await page.screenshot({ path: testInfo.outputPath(`${section}-${theme}-${width}.png`) });
          }
        } finally {
          await page.keyboard.up('Shift');
        }
      }
    }
  }
});

for (const platform of ['MacIntel', 'Win32', 'Linux x86_64']) {
  test(`library controls follow their shortcuts on ${platform}`, async ({ page }) => {
    const mod = platform === 'MacIntel' ? 'Control' : 'Alt';
    await page.addInitScript(value => Object.defineProperty(navigator, 'platform', { value }), platform);
    await setupScene(page);
    await navigateWorkspace(page, 'Libraries');
    const nav = page.getByRole('navigation', { name: 'Library categories' });
    const actions = page.getByRole('group', { name: 'Library actions' });
    await page.keyboard.down(mod);
    expect(await hint(nav.getByRole('button', { name: 'Characters' }))).toContain('H');
    expect(await hint(actions.getByRole('button').first())).toContain('N');
    await page.keyboard.up(mod);
    for (const [key, name] of sections) {
      await page.keyboard.press(mod + '+Key' + key);
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
      await page.keyboard.press(mod + '+KeyI');
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press(mod + '+KeyN');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(actions).toBeVisible();
    }
    await page.keyboard.press(mod + '+KeyN');
    await expect(page.getByRole('heading', { name: 'New chat', exact: true })).toBeVisible();
    await navigateWorkspace(page, 'Libraries');
    const chat = page.getByRole('button', { name: 'The overdue ferry', exact: true });
    await expect(chat).toHaveAttribute('aria-keyshortcuts', mod + '+Shift+1 Shift+1');
    await page.keyboard.down(mod);
    expect(await hint(chat, '::before')).toContain('⇧1');
    await page.keyboard.press('Shift+Digit1');
    await page.keyboard.up(mod);
    await expect(page.getByLabel('Your next turn')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'The overdue ferry', exact: true }).first()).toBeVisible();
  });
}

test('shift-digits open the filtered, sorted results and respect text, overlays and editors', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }));
  const scene = await setupScene(page);
  for (let i = 1; i <= 11; i++) {
    const { revision } = await page.request.get('/api/library').then(r => r.json());
    await scene.write('/api/library', { revision, kind: 'personas', data: { name: 'Visitor ' + i, description: '' } });
  }
  await page.evaluate(() => localStorage.setItem('roleplay-library-sort-personas', 'name-desc'));
  await page.reload();
  await navigateWorkspace(page, 'Libraries');
  await page.keyboard.press('Control+KeyP');
  const cards = page.getByRole('article');
  await expect(cards).toHaveCount(11);
  const title = (index: number) => cards.nth(index).getByRole('heading').getByRole('button');
  await expect(title(0)).toHaveText('Visitor 11');
  await expect(title(10)).not.toHaveAttribute('aria-keyshortcuts', /.+/);
  const before = await cards.first().boundingBox();
  await page.keyboard.down('Control');
  for (let i = 0; i < 10; i++) expect(await hint(title(i), '::before')).toContain('⇧' + ((i + 1) % 10));
  expect(await cards.first().boundingBox()).toEqual(before);
  await page.keyboard.press('Alt+Shift+Digit2');
  await expect(cards).toHaveCount(11);
  await page.keyboard.up('Control');
  expect(await hint(title(0), '::before')).toBe('');
  await page.keyboard.down('Shift');
  expect(await hint(title(9), '::before')).toContain('⇧0');
  await page.keyboard.press('Digit0');
  await page.keyboard.up('Shift');
  const name = page.getByLabel('Name', { exact: true });
  await expect(name).toHaveValue('Visitor 2');
  await name.fill('Unsaved visitor');
  await name.press('Enter');
  await page.keyboard.press('Control+KeyH');
  const leave = page.getByRole('dialog', { name: 'Leave editor?' });
  await expect(leave).toBeVisible();
  await leave.getByRole('button', { name: 'Go back' }).click();
  await page.keyboard.press('Shift+Digit1');
  await expect(name).toHaveValue('Unsaved visitor');
  await name.fill('Visitor 2');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  const search = page.getByRole('searchbox');
  await search.fill('Visitor 1');
  await search.press('Control+Shift+Digit2');
  await expect(search).toBeFocused();
  await search.press('Shift+Digit1');
  await expect(search).toHaveValue('Visitor 1!');
  await search.fill('Visitor 1');
  await page.getByRole('heading', { name: 'Personas', exact: true }).click();
  await expect(cards).toHaveCount(3);
  await cards.first().getByRole('button', { name: /Actions for/ }).click();
  await page.keyboard.press('Shift+Digit2');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+Digit9');
  await expect(cards).toHaveCount(3);
  await page.keyboard.press('Control+Shift+Digit2');
  await expect(name).toHaveValue('Visitor 10');
});

for (const platform of ['MacIntel', 'Win32', 'Linux x86_64']) {
  test(`library editor shortcuts save, cancel and switch sections on ${platform}`, async ({ page }) => {
    const mod = platform === 'MacIntel' ? 'Control' : 'Alt';
    const inPlace = platform === 'MacIntel' ? 'Meta' : 'Control';
    await page.addInitScript(value => Object.defineProperty(navigator, 'platform', { value }), platform);
    await setupScene(page);
    await navigateWorkspace(page, 'Libraries');
    await page.keyboard.press(mod + '+KeyP');
    const name = page.getByRole('textbox', { name: 'Name', exact: true });
    const newPersona = page.getByRole('button', { name: 'New persona' });
    const leave = page.getByRole('dialog', { name: 'Leave editor?' });
    await newPersona.click();
    await page.keyboard.down(mod);
    expect(await hint(page.getByRole('navigation', { name: 'Library categories' }).getByRole('button', { name: 'Characters' }))).toContain('H');
    await page.keyboard.up(mod);
    await name.press('Escape');
    await expect(newPersona).toBeVisible();
    await expect(leave).toBeHidden();

    await newPersona.click();
    await name.fill('Library shortcut visitor');
    await name.press('Escape');
    await expect(leave).toBeVisible();
    await page.keyboard.press(mod + '+KeyS');
    await page.keyboard.press('Escape');
    await expect(leave).toBeHidden();
    await expect(name).toHaveValue('Library shortcut visitor');
    await name.focus();
    await page.keyboard.down(mod);
    expect(await hint(page.getByRole('button', { name: 'Save', exact: true }))).toContain('S');
    await page.keyboard.up(mod);
    await name.press(inPlace + '+KeyS');
    await expect.poll(async () => (await page.request.get('/api/library').then(r => r.json())).personas.length).toBe(1);
    await expect(name).toBeEnabled();
    await name.fill('Revised visitor');
    await page.route('**/api/library/*', route => route.fulfill({ status: 409, json: { message: 'Save rejected by test.' } }), { times: 1 });
    await name.press(mod + '+KeyS');
    await expect(page.getByRole('alert')).toContainText('Save rejected by test.');
    await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
    await expect(name).toHaveValue('Revised visitor');
    await name.press(mod + '+KeyS');
    const card = page.getByRole('button', { name: 'Revised visitor', exact: true });
    await expect(card).toBeVisible();

    await card.click();
    await name.fill('Discard this edit');
    await name.press('Escape');
    await leave.getByRole('button', { name: 'Leave editor' }).click();
    await expect(card).toBeVisible();
    await card.click();
    await name.fill('Another unsaved change');
    await name.press('Enter');
    await page.keyboard.press(mod + '+KeyH');
    await leave.getByRole('button', { name: 'Leave editor' }).click();
    await expect(page.getByRole('button', { name: 'New character' })).toBeVisible();
    await page.keyboard.press(mod + '+KeyP');
    await expect(card).toBeVisible();
    await card.click();
    await page.keyboard.press(mod + '+KeyP');
    await expect(card).toBeVisible();
  });
}

test('compact editor keeps open picker input local and saves from a closed picker', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'Win32' }));
  await page.setViewportSize({ width: 390, height: 844 });
  await setupScene(page);
  await navigateWorkspace(page, 'Libraries');
  await page.keyboard.press('Alt+KeyM');
  await page.keyboard.press('Shift+Digit1');
  const picker = page.getByRole('combobox', { name: 'Summarization Connection', exact: true });
  await picker.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  await picker.press('Alt+KeyS');
  await expect(page.getByRole('listbox')).toBeVisible();
  await picker.press('Escape');
  await expect(page.getByRole('listbox')).toBeHidden();
  await expect(picker).toBeFocused();
  await picker.press('Alt+KeyS');
  await expect(page.getByRole('button', { name: 'New memory preset', exact: true })).toBeVisible();
});
