import { expect, type Locator } from '@playwright/test';
import { themeSchema } from '../../src/shared/appearance';
import { test } from './appearance-test';
import { navigateWorkspace } from './workspace-navigation';

async function paragraphWidths(region: Locator) {
  return Promise.all(['user', 'assistant'].map(role =>
    region.locator(`.part.${role} .chat-markdown p`).first().evaluate(node => node.getBoundingClientRect().width)));
}

for (const theme of themeSchema.options) test(`adjusts the chat column and previews the reading width in ${theme}`, async ({ page, setAppearance }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  const headers = { Origin: new URL(page.url()).origin };
  const chat = await page.request.post('/api/chats', { headers, data: { title: 'Reading width', targetInputTokens: 32000,
    connectionId: null, promptId: 'default', characterId: null, personaId: null } });
  expect(chat.ok(), await chat.text()).toBe(true);
  const { id } = await chat.json();
  const { revision } = await page.request.get(`/api/chats/${id}`).then(response => response.json());
  const seeded = await page.request.put(`/api/__test/transcripts/${id}`, { headers, data: { revision,
    turns: [{ user: 'I lift the lantern.', assistant: 'The guide rests a hand on the banister.', complete: true }] } });
  expect(seeded.ok()).toBe(true);
  await page.evaluate(id => localStorage.setItem('roleplay-chat', id), id);
  await page.reload();
  await setAppearance({ theme, chatColumnWidth: 1050 });
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true });
  await expect(conversation).toHaveCSS('width', '1050px');
  const storyWidths = await paragraphWidths(conversation);
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Chats & presets' }).click();
  const slider = page.getByRole('slider', { name: 'Maximum chat width', exact: true });
  const preview = page.getByRole('region', { name: 'Chat text preview' });
  const width = () => preview.evaluate(node => node.getBoundingClientRect().width);
  expect(await paragraphWidths(preview)).toEqual(storyWidths);
  const original = await width();
  await slider.press('Home');
  await expect(slider).toHaveValue('550');
  await expect.poll(width).toBeLessThan(original);
  await slider.press('ArrowRight');
  await expect(slider).toHaveValue('600');
  const row = page.locator('.settings-row').filter({ has: slider });
  await row.screenshot({ path: testInfo.outputPath('desktop.png') });
  const narrowerWidths = await paragraphWidths(preview);
  await navigateWorkspace(page, 'Story');
  await expect(conversation).toHaveCSS('width', '600px');
  expect(await paragraphWidths(conversation)).toEqual(narrowerWidths);
  await page.reload();
  await expect(conversation).toHaveCSS('width', '600px');
  await page.getByRole('button', { name: 'Hide chat sidebar' }).click();
  await expect(conversation).toHaveCSS('width', '600px');
  for (const viewport of [801, 800, 390]) {
    await page.setViewportSize({ width: viewport, height: 850 });
    await expect(conversation).toHaveCSS('width', `${Math.min(viewport, 600)}px`);
    const expected = await paragraphWidths(conversation);
    await navigateWorkspace(page, 'Settings');
    await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Chats & presets' }).click();
    await expect(slider).toHaveValue('600');
    expect(await paragraphWidths(preview)).toEqual(expected);
    expect(await page.locator('.settings-panel').evaluate(panel => panel.scrollWidth <= panel.clientWidth)).toBe(true);
    if (viewport === 390) await row.screenshot({ path: testInfo.outputPath('phone.png') });
    await navigateWorkspace(page, 'Story');
  }
});
