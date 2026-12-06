import { expect, type Page } from '@playwright/test';

export async function dismissWarning(page: Page, message: string) {
  const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
  await expect(warning.getByRole('alert')).toHaveText(message);
  await warning.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(warning).toHaveCount(0);
}
