import { expect, type Page } from '@playwright/test';

export async function workspaceChoices(page: Page) {
  const nav = page.getByRole('banner').getByRole('navigation');
  await expect(nav).toBeVisible();
  const trigger = nav.locator('button[aria-haspopup="menu"]');
  if (await trigger.isVisible()) {
    if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
    return nav.getByRole('menuitem');
  }
  return nav.getByRole('button');
}

export async function navigateWorkspace(page: Page, name: string) {
  const choices = await workspaceChoices(page);
  await choices.and(page.getByText(name, { exact: true })).click();
}

export async function expectCurrentWorkspace(page: Page, name: string) {
  const nav = page.getByRole('banner').getByRole('navigation');
  await expect(nav).toBeVisible();
  const trigger = nav.locator('button[aria-haspopup="menu"]');
  if (await trigger.isVisible()) await expect(trigger).toHaveAccessibleDescription(name);
  else await expect(nav.locator('button[aria-current=page]')).toHaveText(name);
}
