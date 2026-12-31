import { createServer } from 'node:http';
import { expect, request, type Page } from '@playwright/test';
import { lanStatusSchema } from '../../src/shared/lan';
import { test } from './isolated-app';
import { starterChatStorage } from '../support/starter-chat-storage';

export const phonePassword = 'browser-synthetic-password';

export async function freeLanPort() {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing LAN test port');
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}

export async function setPhonePassword(page: Page, password = phonePassword) {
  const section = page.getByRole('region', { name: 'Owner password' });
  await section.getByRole('button', { name: /^(Set|Change) password$/ }).click();
  await section.getByLabel('New password', { exact: true }).fill(password);
  await section.getByLabel('Confirm password').fill(password);
  await section.getByRole('button', { name: 'Save password' }).click();
  await expect(section.getByRole('status')).toBeVisible();
}

// Use a separate desktop client so the browser under test starts with no cookies.
export async function phoneUrl(origin: string, password = phonePassword) {
  const desktop = await request.newContext({ baseURL: origin, extraHTTPHeaders: { Origin: origin } });
  try {
    const session = await desktop.post('/api/session', { data: {} });
    expect(session.ok()).toBe(true);
    const status = lanStatusSchema.parse(await (await desktop.get('/api/application/lan')).json());
    if (!status.passwordSet) {
      const saved = await desktop.put('/api/application/password', { data: { password, passwordRevision: status.passwordRevision } });
      expect(saved.ok(), await saved.text()).toBe(true);
    }
    const port = await freeLanPort();
    const enabled = await desktop.put('/api/application/lan', { data: {
      revision: status.revision, enabled: true, automatic: false, interfaceId: status.interfaces[0].id, port,
    } });
    expect(enabled.ok(), await enabled.text()).toBe(true);
    return 'https://127.0.0.1:' + port;
  } finally { await desktop.dispose(); }
}

export const phoneTest = test.extend({
  ignoreHTTPSErrors: true,
  baseURL: async ({ browserApp }, use) => use(await phoneUrl(browserApp.url)),
  storageState: async ({ baseURL }, use) => use(starterChatStorage(baseURL!)),
});

export async function signInOnPhone(page: Page) {
  await page.getByLabel('Owner password').fill(phonePassword);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
}
