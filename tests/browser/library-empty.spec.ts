import { expect } from '@playwright/test';
import { englishMessages } from '../../src/shared/localization-en';
import { test } from './isolated-app';
import { openLibraryActions, selectLibraryCategory } from './library-card-helpers';
import { navigateWorkspace } from './workspace-navigation';

test('offers first-record actions and keeps browsing available through a search with no matches', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await navigateWorkspace(page, 'Libraries');

  for (const [category, create, importLabel, guide] of [
    ['Characters', 'New character', 'Import character', 'libraries.empty_characters'],
    ['Lorebooks', 'New lorebook', 'Import lorebook', 'libraries.empty_lorebooks'],
    ['Connections', 'New Connection', 'Import Connection...', 'libraries.empty_connections'],
    ['Personas', 'New persona', 'Import persona', 'libraries.empty_personas'],
  ] as const) {
    await selectLibraryCategory(page, category);
    const panel = page.getByRole('region', { name: category, exact: true });
    await expect(panel.getByText(englishMessages[guide])).toBeVisible();
    await expect(panel.getByRole('searchbox')).toHaveCount(0);
    await expect(panel.getByRole('combobox', { name: /^Sort / })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: create, exact: true })).toBeEnabled();
    await panel.getByRole('button', { name: importLabel, exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Close import' }).click();
  }

  const personas = page.getByRole('region', { name: 'Personas', exact: true });
  await personas.getByRole('button', { name: 'New persona', exact: true }).click();
  await personas.getByLabel('Name', { exact: true }).fill('The cartographer');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const search = personas.getByRole('searchbox', { name: 'Search personas' });
  await search.fill('pilot');
  await expect(personas.getByRole('article')).toHaveCount(0);
  await expect(personas.getByRole('status')).toContainText('match your search');
  await expect(personas.getByText(englishMessages['libraries.empty_personas'])).toHaveCount(0);
  await expect(personas.getByRole('combobox', { name: 'Sort personas' })).toBeEnabled();
  await search.clear();
  const card = personas.getByRole('article').filter({ hasText: 'The cartographer' });
  await (await openLibraryActions(page, card)).getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(search).toHaveCount(0);
  await expect(personas.getByText(englishMessages['libraries.empty_personas'])).toBeVisible();
  await expect(personas.getByRole('button', { name: 'New persona', exact: true })).toBeEnabled();
});
