import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { themeSchema } from '../../src/shared/appearance';
import type { LauncherUpdateFile } from '../../src/server/launcher-update';
import { startBrowserApp } from '../support/browser-app';
import { test as isolatedTest } from './isolated-app';
import { setupScene } from './scene-fixture';
import { navigateWorkspace } from './workspace-navigation';

const test = isolatedTest.extend<{ statusFile: LauncherUpdateFile }>({
  statusFile: async ({}, use, testInfo) => {
    const launchId = randomUUID();
    mkdirSync(testInfo.outputDir, { recursive: true });
    const path = testInfo.outputPath('update-' + launchId + '.status');
    try { await use({ path, launchId }); }
    finally { rmSync(path, { force: true }); }
  },
  browserApp: async ({ statusFile }, use) => {
    const app = await startBrowserApp(0, { launcherUpdate: statusFile });
    try { await use(app); }
    finally { await app.close(); }
  },
});

function publish(path: string, phase: 'preparing' | 'ready' | 'finished') {
  writeFileSync(path + '.tmp', phase);
  renameSync(path + '.tmp', path);
}

test('dismissal lasts for the current phase and launch across navigation and reload', async ({ page, statusFile }) => {
  await setupScene(page);
  const draft = page.getByLabel('Your next turn');
  await draft.fill('Keep this draft through the update.');
  const notice = page.locator('.launcher-update-notice');
  await expect(notice).toHaveCount(0);
  publish(statusFile.path, 'preparing');
  await expect(notice).toContainText('Preparing an ORE update');
  await expect(draft).toBeFocused();
  await notice.getByRole('button', { name: 'Dismiss' }).click();
  await expect(notice).toHaveCount(0);
  await navigateWorkspace(page, 'Settings');
  await expect(notice).toHaveCount(0);
  publish(statusFile.path, 'ready');
  await expect(notice).toContainText('ORE-launcher.bat');
  await navigateWorkspace(page, 'Story');
  await expect(draft).toHaveValue('Keep this draft through the update.');
  const dismiss = notice.getByRole('button', { name: 'Dismiss' });
  await dismiss.focus();
  await page.keyboard.press('Enter');
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(draft).toHaveValue('Keep this draft through the update.');
  await navigateWorkspace(page, 'Settings');
  await expect(notice).toHaveCount(0);
});

for (const phase of ['preparing', 'ready'] as const) test(`shows ${phase} on reconnect across themes and viewports`, async ({ page, statusFile }, testInfo) => {
  const scene = await setupScene(page);
  const notice = page.locator('.launcher-update-notice');
  publish(statusFile.path, phase);
  for (const theme of themeSchema.options) {
    await scene.setTheme(theme);
    await expect(notice).toContainText(phase === 'ready' ? 'ORE-launcher.bat' : 'Preparing an ORE update');
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 840 });
      await expect(notice).toBeInViewport({ ratio: 1 });
      await expect(notice.getByRole('button', { name: 'Dismiss' })).toBeInViewport({ ratio: 1 });
      expect(await notice.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(theme + '-' + width + '.png') });
    }
  }
  if (phase === 'preparing') {
    publish(statusFile.path, 'finished');
    await expect(notice).toHaveCount(0);
  }
});
