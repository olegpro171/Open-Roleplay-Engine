import { navigateWorkspace } from './workspace-navigation';
import { expect, type Locator } from '@playwright/test';
import { themeSchema } from '../../src/shared/appearance';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';

test.use({ browserName: 'webkit' });

for (const language of [
  { locale: 'ru', workspace: 'Библиотека', category: 'Пресеты памяти', create: 'Новый пресет памяти',
    import: 'Импортировать пресет памяти', shortCreate: 'Создать', shortImport: 'Импорт' },
  { locale: 'en', workspace: 'Libraries', category: 'Memory presets', create: 'New memory preset',
    import: 'Import memory preset', shortCreate: 'New', shortImport: 'Import' },
]) test(`keeps ${language.locale} Memory presets header labels readable as the actions reflow`, async ({ page }, testInfo) => {
  const scene = await setupScene(page);
  await page.evaluate(locale => localStorage.setItem('ore-interface-language', locale), language.locale);
  const heading = page.getByRole('heading', { name: language.category, exact: true, level: 1 });
  const create = page.getByRole('button', { name: language.create, exact: true });
  const importButton = page.getByRole('button', { name: language.import, exact: true });
  const fits = (label: Locator) => label.evaluate(element => {
    const text = document.createRange();
    text.selectNodeContents(element);
    const bounds = element.getBoundingClientRect();
    const content = text.getBoundingClientRect();
    return content.width > 0 && content.left >= bounds.left - 1 && content.right <= bounds.right + 1;
  });
  for (const theme of language.locale === 'ru' ? themeSchema.options : ['dark'] as const) {
    await page.setViewportSize({ width: 900, height: 900 });
    await scene.setTheme(theme);
    await navigateWorkspace(page, language.workspace);
    await page.getByRole('button', { name: language.category, exact: true }).click();
    for (const width of [900, 875, 874, 801, 800, 390, 320, 900]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(heading).toBeVisible();
      expect(await fits(heading.locator('.fading-label:visible')), `heading at ${width}px`).toBe(true);
      for (const [action, label] of [[create, language.shortCreate], [importButton, language.shortImport]] as const) {
        await expect(action).toBeInViewport({ ratio: 1 });
        const text = action.getByText(label, { exact: true });
        await expect(text).toBeVisible();
        expect(await fits(text)).toBe(true);
      }
      const [titleBox, createBox, importBox] = await Promise.all([heading.boundingBox(), create.boundingBox(), importButton.boundingBox()]);
      if (!titleBox || !createBox || !importBox) throw new Error('Missing header controls');
      expect(createBox.y).toBe(importBox.y);
      if (width === 900) expect(createBox.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width - 1);
      if (width === 320 && language.locale === 'ru') expect(createBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height - 1);
      if (width === 900 || width === 320) {
        await page.locator('.library-list-header').screenshot({ path: testInfo.outputPath(`${theme}-${width}.png`), animations: 'disabled' });
      }
    }
  }
});

test('sizes the same Russian labels after gradual and direct resizes', async ({ page }) => {
  const resize = (width: number) => page.setViewportSize({ width, height: 1000 });
  await resize(1280);
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  await navigateWorkspace(page, 'Библиотека');

  const toolbar = page.getByRole('group', { name: 'Действия библиотеки' });
  const newChat = toolbar.getByRole('button', { name: 'Новый чат', exact: true });
  const importChat = toolbar.getByRole('button', { name: 'Импортировать чат из JSONL', exact: true });
  const picker = page.getByRole('combobox', { name: 'Разделы библиотеки', exact: true });
  const contextPresets = page.getByRole('option', { name: 'Пресеты памяти', exact: true });
  const heights = async () => {
    await picker.click();
    await expect(contextPresets).toBeInViewport();
    const result = await Promise.all([newChat, importChat, contextPresets].map(button =>
      button.evaluate(element => Math.round(element.getBoundingClientRect().height))));
    await page.keyboard.press('Escape');
    return result;
  };

  for (const width of [900, 801, 800, 650, 550, 421, 420, 390, 360, 350, 340, 336]) await resize(width);
  const gradual = await heights();
  await resize(1280);
  await resize(336);
  expect(await heights()).toEqual(gradual);
  expect(gradual.slice(0, 2)).toEqual([44, 44]);
  expect(gradual[2]).toBeGreaterThanOrEqual(44);

  await resize(320);
  const [newHeight, importHeight] = await heights();
  expect(importHeight).toBeGreaterThanOrEqual(44);
  expect(newHeight).toBe(importHeight);
  expect(await importChat.evaluate(button => {
    const label = document.createRange();
    label.selectNodeContents(button);
    const text = label.getBoundingClientRect();
    const bounds = button.getBoundingClientRect();
    return text.top >= bounds.top && text.bottom <= bounds.bottom;
  })).toBe(true);
  await resize(336);
  expect(await heights()).toEqual(gradual);
});

test('keeps the selected category and unsaved editor actions reachable in short landscape windows', async ({ page }) => {
  await setupScene(page);
  await navigateWorkspace(page, 'Libraries');
  const current = page.getByRole('navigation', { name: 'Library categories' }).getByRole('button', { name: 'Memory presets' });
  await current.click();
  await page.getByRole('button', { name: 'New memory preset' }).click();
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  await name.fill('Voyage');
  const picker = page.getByRole('combobox', { name: 'Library categories' });
  const actions = page.getByRole('group', { name: 'Editor actions' });
  for (const [width, height] of [[800, 390], [801, 390], [812, 320], [844, 390], [844, 500], [844, 501], [1024, 560], [1024, 720]]) {
    await page.setViewportSize({ width, height });
    if (height <= 500) {
      await expect(picker).toBeInViewport({ ratio: 1 });
      await expect(picker).toContainText('Memory presets');
      await picker.click();
      await expect(page.getByRole('option', { name: 'Memory presets', selected: true })).toBeInViewport();
      await page.keyboard.press('Escape');
    } else {
      await expect(current).toBeInViewport({ ratio: 1 });
    }
    await expect(actions.getByRole('button', { name: 'Save' })).toBeInViewport({ ratio: 1 });
    await expect(actions.getByRole('button', { name: 'Cancel' })).toBeInViewport({ ratio: 1 });
    await expect(name).toHaveValue('Voyage');
  }
});
