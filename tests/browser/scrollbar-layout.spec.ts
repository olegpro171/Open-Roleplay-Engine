import { expect } from '@playwright/test';
import { test } from './isolated-app';
import { defaultContextPreset } from '../../src/shared/context';
import { setupScene } from './scene-fixture';
import { navigateWorkspace } from './workspace-navigation';

// Headless Chromium normally hides scrollbars, masking layout changes on overflow.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'], args: ['--disable-features=OverlayScrollbar'] } });

test('vertical overflow preserves chat actions and Library header positions', async ({ page, browserApp: { store } }) => {
  // Trigger overflow without switching to short-screen navigation.
  for (let i = 0; i < 4; i++) {
    store.saveLibrary(store.libraryRevision(), 'contexts', { ...defaultContextPreset, name: `Overflow preset ${i}` });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setupScene(page);
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  const sidebar = page.locator('.story-meta');
  const context = sidebar.locator('summary');
  await expect(context).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const actions = sidebar.locator('.chat-page-actions button');
  const dimensions = () => actions.evaluateAll(buttons => buttons.map(button => {
    const { x, width, height } = button.getBoundingClientRect();
    return { x, width, height };
  }));
  const before = await dimensions();
  expect(before.length).toBeGreaterThan(0);
  expect(new Set(before.map(button => button.height)).size).toBe(1);
  const overflows = (node: Element) => node.scrollHeight > node.clientHeight;
  expect(await sidebar.evaluate(overflows)).toBe(false);
  await context.click();
  expect(await sidebar.evaluate(overflows)).toBe(true);
  expect(await dimensions()).toEqual(before);

  await navigateWorkspace(page, 'Библиотека');
  await page.getByRole('button', { name: 'Пресеты памяти', exact: true }).click();
  const panel = page.locator('.library-panel');
  const importButton = page.getByRole('button', { name: 'Импортировать пресет памяти', exact: true });
  await expect(importButton).toBeVisible();
  expect(await panel.evaluate(overflows)).toBe(false);
  const position = await importButton.boundingBox();
  await page.setViewportSize({ width: 1440, height: 501 });
  expect(await panel.evaluate(overflows)).toBe(true);
  expect(await importButton.boundingBox()).toEqual(position);
});

test('Library keeps its width through the frame that restores the list after editing', async ({ page }) => {
  await setupScene(page);
  await navigateWorkspace(page, 'Libraries');
  await page.getByRole('button', { name: 'Memory presets', exact: true }).click();
  const panel = page.locator('.library-panel');
  const create = page.getByRole('button', { name: 'New memory preset', exact: true });
  await create.click();
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  await expect(cancel).toBeVisible();
  const widths = await panel.evaluateHandle(node => {
    const values = [node.clientWidth];
    const observer = new ResizeObserver(() => values.push(node.clientWidth));
    observer.observe(node);
    return { values, observer };
  });
  await cancel.click();
  await expect(create).toBeVisible();
  const samples = await widths.evaluate(async ({ values, observer }) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    observer.disconnect();
    return values;
  });
  expect(new Set(samples).size, `Panel widths: ${samples.join(', ')}`).toBe(1);
});

test('short composer and turn menus have equal space on both sides of their actions', async ({ page }) => {
  await setupScene(page);
  const menu = page.getByRole('menu');
  const checkInsets = async () => {
    await expect(menu).toBeVisible();
    const gaps = await menu.getByRole('menuitem').first().evaluate(item => {
      const panel = item.closest('[role="menu"]')!.getBoundingClientRect();
      const button = item.getBoundingClientRect();
      return { left: button.left - panel.left, right: panel.right - button.right };
    });
    expect(gaps.right).toBeCloseTo(gaps.left, 0);
  };

  await page.getByRole('button', { name: 'Composer actions' }).click();
  await checkInsets();
  await menu.getByRole('menuitem', { name: 'Add manual turn' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Response').fill('Footsteps.');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'More turn actions' }).click();
  await checkInsets();
});
