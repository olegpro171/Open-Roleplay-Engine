import { expect, type Page } from '@playwright/test';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { seedTranscript } from '../support/transcript-fixture';
import { test } from './isolated-app';
import { navigateWorkspace } from './workspace-navigation';

async function openChatAppearance(page: Page) {
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Chats & presets', exact: true }).click();
  return page.getByRole('region', { name: 'Chat appearance', exact: true });
}

test('hides both speaker labels after saving and restores them on request', async ({ page, browserApp }, testInfo) => {
  const { store } = browserApp;
  const characterId = store.saveLibrary(store.libraryRevision(), 'characters', {
    name: 'Mira', description: '', personality: '', scenario: '', first_mes: '', mes_example: '',
  });
  const personaId = store.saveLibrary(store.libraryRevision(), 'personas', { name: 'Leon', description: '' });
  store.updateChat(0, 'main', { title: 'The lantern', characterId, personaId, targetInputTokens: 32_000 });
  const user = '“Mira, look at the lantern.”';
  const assistant = 'The lantern flickers.';
  seedTranscript(store, store.snapshot().revision, 'main', [{ user, assistant, complete: true }]);
  const originalChat = store.snapshot();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
  const labels = turn.locator('.part-heading');
  await expect(labels).toHaveText(['Leon', 'Mira']);

  const appearancePath = '/api/application/appearance';
  const readAppearance = async () => appearanceStatusSchema.parse(await page.request.get(appearancePath).then(response => response.json()));
  const settings = await openChatAppearance(page);
  const checkbox = settings.getByRole('checkbox', { name: 'Show character and persona names', exact: true });
  const preview = settings.getByRole('region', { name: 'Chat text preview' });
  await expect(checkbox).toBeChecked();
  await expect(preview.locator('.part-heading')).toHaveText(['You', 'Character']);

  await page.route(`**${appearancePath}`, route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 503, json: { message: 'Synthetic appearance save failure' } }) : route.continue());
  await checkbox.press('Space');
  await expect(settings.getByRole('alert')).toContainText('Synthetic appearance save failure');
  await expect(preview.locator('.part-heading')).toHaveCount(0);
  expect((await readAppearance()).settings.showSpeakerNames).toBe(true);
  await navigateWorkspace(page, 'Story');
  await expect(labels).toHaveText(['Leon', 'Mira']);

  await page.unroute(`**${appearancePath}`);
  await openChatAppearance(page);
  await expect(checkbox).not.toBeChecked();
  await settings.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(settings.getByRole('alert')).toHaveCount(0);
  await expect.poll(async () => (await readAppearance()).settings.showSpeakerNames).toBe(false);
  await navigateWorkspace(page, 'Story');
  await expect(labels).toHaveCount(0);
  await page.reload();
  await expect(turn.getByText(user, { exact: true })).toBeVisible();
  await expect(turn.getByText(assistant, { exact: true })).toBeVisible();
  await expect(labels).toHaveCount(0);

  for (const theme of themeSchema.options) {
    const current = await readAppearance();
    const response = await page.request.put(appearancePath, { headers: { Origin: browserApp.url },
      data: { revision: current.revision, settings: { ...current.settings, theme } } });
    expect(response.ok(), await response.text()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(turn.getByText(user, { exact: true })).toBeInViewport({ ratio: 1 });
      await expect(turn.getByText(assistant, { exact: true })).toBeInViewport({ ratio: 1 });
      await expect(labels).toHaveCount(0);
      await turn.screenshot({ path: testInfo.outputPath(`transcript-${theme}-${width}.png`) });

      await openChatAppearance(page);
      await checkbox.scrollIntoViewIfNeeded();
      await expect(checkbox).toBeInViewport({ ratio: 1 });
      await expect(checkbox).not.toBeChecked();
      await checkbox.locator('..').screenshot({ path: testInfo.outputPath(`setting-${theme}-${width}.png`) });
      await navigateWorkspace(page, 'Story');
    }
  }

  await openChatAppearance(page);
  await checkbox.check();
  await expect.poll(async () => (await readAppearance()).settings.showSpeakerNames).toBe(true);
  await expect(preview.locator('.part-heading')).toHaveText(['You', 'Character']);
  await navigateWorkspace(page, 'Story');
  await expect(labels).toHaveText(['Leon', 'Mira']);
  expect(store.snapshot()).toEqual(originalChat);
});
