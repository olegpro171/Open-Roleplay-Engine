import { expect } from '@playwright/test';
import type { LibrarySnapshot } from '../../src/shared/library';
import { openChatTool, participantRow } from './chat-tools';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';

test('Character picker combines all selected tags with search and keeps filters local to the dialog', async ({ page }) => {
  const scene = await setupScene(page);
  const original = (await scene.state()).settings.characterId;
  const library = (): Promise<LibrarySnapshot> => page.request.get('/api/library').then(response => response.json());
  const tag = async (name: string): Promise<string> =>
    (await scene.write('/api/library/tags', { revision: (await library()).revision, name })).id;
  const mystery = await tag('Mystery');
  const harbor = await tag('Harbor');
  const character = async (name: string, description: string, tagIds: string[]): Promise<string> =>
    (await scene.write('/api/library', {
      kind: 'characters', revision: (await library()).revision, tagIds,
      data: { name, description, first_mes: '', personality: '', scenario: '', mes_example: '' },
    })).id;
  const quinn = await character('Quinn', 'The lighthouse detective.', [mystery, harbor]);
  await character('Alex', 'A detective in the mountains.', [mystery]);
  await character('Sasha', 'A coastguard.', [harbor]);
  await character('Emil', 'The watchman on the pier.', [mystery, harbor]);
  await page.reload();
  await openChatTool(page, 'Chat settings');
  const trigger = page.getByRole('button', { name: 'Character', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Select character', exact: true });
  const search = dialog.getByRole('searchbox', { name: 'Search by name or description' });
  const tags = dialog.locator('summary').filter({ hasText: 'Tags' });
  const tagSearch = dialog.getByRole('searchbox', { name: 'Search tags' });
  const chip = (name: string) => dialog.getByRole('button', { name, exact: true });
  const results = dialog.getByRole('region', { name: 'Search results' }).getByRole('button', { name: /^(Mira|Quinn|Alex|Sasha|Emil)$/ });
  await page.getByLabel('Chat title', { exact: true }).fill('The ferry at midnight');
  await trigger.press('Meta+s');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(async () => (await scene.state()).settings.title).toBe('The ferry at midnight');
  await expect(trigger).toBeEnabled();
  await trigger.press('Enter');
  await expect(participantRow(dialog, 'Mira')).toHaveAttribute('aria-current', 'true');
  await expect(tagSearch).toBeHidden();
  await tags.click();
  await tagSearch.fill('myst');
  await expect(chip('Harbor')).toHaveCount(0);
  await tagSearch.press('Enter');
  await expect(chip('Mystery')).toHaveAttribute('aria-pressed', 'true');
  await expect(results).toHaveCount(3);
  await expect(participantRow(dialog, 'Sasha')).toHaveCount(0);
  await tagSearch.clear();
  await chip('Harbor').click();
  await expect(results).toHaveCount(2);
  await expect(dialog.getByText('2 / 5', { exact: true })).toBeVisible();
  await expect(participantRow(dialog, 'Emil')).toBeVisible();
  await expect(participantRow(dialog, 'Quinn')).toBeVisible();

  await page.setViewportSize({ width: 320, height: 640 });
  await search.fill('DETECTIVE');
  await expect(results).toHaveCount(1);
  await expect(participantRow(dialog, 'Quinn')).toBeVisible();
  await search.press('Escape');
  await expect(tagSearch).toBeHidden();
  await expect(search).toHaveValue('DETECTIVE');
  await dialog.getByRole('button', { name: 'Remove tag Harbor', exact: true }).click();
  await expect(results).toHaveCount(2);
  await expect(participantRow(dialog, 'Alex')).toBeVisible();
  await search.fill('coastguard');
  await expect(results).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Clear search and filters' })).toBeVisible();
  await tags.click();
  await dialog.getByRole('button', { name: 'Clear tags', exact: true }).click();
  await expect(search).toHaveValue('coastguard');
  await expect(participantRow(dialog, 'Sasha')).toBeVisible();
  await chip('Harbor').click();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(trigger).toContainText('Mira');
  await trigger.press('Enter');
  await expect(search).toHaveValue('');
  await expect(tagSearch).toBeHidden();
  await expect(results).toHaveCount(5);
  await expect(participantRow(dialog, 'Mira')).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();

  await trigger.press('q');
  await expect(search).toHaveValue('q');
  await expect(results).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(trigger).toContainText('Quinn');
  expect((await scene.state()).settings.characterId).toBe(original);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByLabel('Your next turn')).toBeVisible();
  expect((await scene.state()).settings.characterId).toBe(quinn);
});

test('Character picker opens at the current record and filters across result pages', async ({ page }) => {
  const scene = await setupScene(page);
  const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  const tag = await scene.write('/api/library/tags', { revision: library.revision, name: 'Navigator' });
  let revision = tag.revision;
  for (let i = 1; i <= 51; i++) {
    const saved = await scene.write('/api/library', {
      kind: 'characters', revision, tagIds: i === 1 ? [tag.id] : [],
      data: { name: `Guide ${i}`, description: '', personality: '', scenario: '', first_mes: '', mes_example: '' },
    });
    revision = saved.libraryRevision;
  }
  await page.evaluate(() => localStorage.setItem('roleplay-library-sort-characters', 'name-asc'));
  await page.reload();
  await openChatTool(page, 'Chat settings');
  const trigger = page.getByRole('button', { name: 'Character', exact: true });
  const picker = page.getByRole('dialog', { name: 'Select character', exact: true });
  const current = participantRow(picker, 'Mira');
  const first = participantRow(picker, 'Guide 1');
  await trigger.click();
  await expect(current).toHaveAttribute('aria-current', 'true');
  await expect(current).toBeInViewport();
  await expect(first).toHaveCount(0);
  await picker.getByRole('button', { name: 'Previous page' }).click();
  await expect(first).toBeInViewport();
  await expect(current).toHaveCount(0);
  await picker.getByRole('button', { name: 'Next page' }).click();
  await expect(current).toBeInViewport();
  await picker.locator('summary').filter({ hasText: 'Tags' }).click();
  await picker.getByRole('button', { name: 'Navigator', exact: true }).click();
  await expect(first).toBeInViewport();
  await expect(current).toHaveCount(0);
  await first.click();
  await expect(trigger).toContainText('Guide 1');
  await trigger.click();
  await expect(first).toHaveAttribute('aria-current', 'true');
  await expect(picker.getByRole('button', { name: 'Next page' })).toBeEnabled();
});

test('Character picker keeps off-page tags removable and resets an empty search without changing the draft', async ({ page }) => {
  const scene = await setupScene(page);
  const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  let revision = library.revision;
  for (let i = 1; i <= 51; i++) {
    const name = 'Tag ' + String(i).padStart(2, '0');
    revision = (await scene.write('/api/library/tags', { revision, name })).revision;
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await page.reload();
  await openChatTool(page, 'Chat settings');
  const trigger = page.getByRole('button', { name: 'Character', exact: true });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: 'Select character' });
  const search = picker.getByRole('searchbox', { name: 'Search by name or description' });
  const tagSearch = picker.getByRole('searchbox', { name: 'Search tags' });
  const first = picker.getByRole('button', { name: 'Tag 01' });
  const last = picker.getByRole('button', { name: 'Tag 51' });
  await picker.locator('summary').filter({ hasText: 'Tags' }).click();
  await first.click();
  await expect(last).toHaveCount(0);
  await picker.getByRole('button', { name: 'Next tags' }).click();
  await last.click();
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await first.click();
  await expect(first).toHaveCount(0);
  await tagSearch.fill('01');
  await expect(last).toHaveAttribute('aria-pressed', 'true');
  await search.fill('keeper');
  await picker.getByRole('button', { name: 'Clear search and filters' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(tagSearch).toBeHidden();
  await expect(participantRow(picker, 'Mira')).toHaveAttribute('aria-current', 'true');
  await picker.locator('summary').filter({ hasText: 'Tags' }).click();
  await expect(tagSearch).toHaveValue('');
  await expect(first).toHaveAttribute('aria-pressed', 'false');
  await picker.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(trigger).toContainText('Mira');
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeHidden();
});
