import { openLibraryActions, selectLibraryCategory } from './library-card-helpers';
import { navigateWorkspace } from './workspace-navigation';
import { createServer } from 'node:http';
import { createHash, X509Certificate } from 'node:crypto';
import { connect } from 'node:tls';
import { readFile } from 'node:fs/promises';
import { test as isolatedTest } from './isolated-app';
import { expect } from '@playwright/test';
import { test } from './appearance-test';
import type { ChatSnapshot } from '../../src/shared/contracts';
import { lanStatusSchema } from '../../src/shared/lan';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { startBrowserApp } from '../support/browser-app';

test('enables LAN from Application Settings and uses the app over HTTPS with its downloaded CA', async ({ page, browser, request, setAppearance }, testInfo) => {
  const session = await request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  const command = async (path: string, data: unknown) => {
    const response = await page.request.post(path, { headers: { Origin: 'http://127.0.0.1:4173' }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { endpoint } = await request.get('/__test/endpoint').then(response => response.json());
  const library = await page.request.get('/api/library').then(response => response.json());
  const connection = await command('/api/library', { revision: library.revision, kind: 'connections', data: { name: 'LAN browser model', endpoint, model: 'synthetic-roleplay', contextWindow: 32000, maxOutputTokens: 1000, customParameters: {} } });
  const chat = await command('/api/chats', { title: 'LAN browser proof', targetInputTokens: 10000, connectionId: connection.id, promptId: 'default', characterId: null, personaId: null });
  await navigateWorkspace(page, 'Settings');
  const settings = page.getByRole('region', { name: 'Phone access', exact: true });
  await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Access', exact: true }).click();
  const turnOn = settings.getByRole('button', { name: 'Turn on phone access' });
  const turnOff = settings.getByRole('button', { name: 'Turn off access' });
  const network = settings.getByText('Network settings', { exact: true });
  const setup = settings.getByText('Set up a new phone', { exact: true });
  const prepare = settings.getByText('Prepare a phone while access is off', { exact: true });
  const download = settings.getByRole('link', { name: 'Download ORE root certificate' });
  await expect(turnOn).toBeEnabled();
  await expect(settings.getByLabel('Select network automatically')).toBeHidden();
  await turnOn.focus();
  await page.keyboard.press('Tab');
  await expect(turnOn).toBeFocused();
  await prepare.focus();
  await expect(prepare).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(settings.getByRole('button', { name: 'Create certificate', exact: true })).toBeVisible();
  await page.keyboard.press('Enter');
  await network.click();
  await expect(settings.getByLabel('Select network automatically')).toBeChecked();
  await expect(settings.getByRole('combobox', { name: 'Local network' })).toHaveCount(0);
  await expect(settings.getByLabel('LAN port', { exact: true })).toHaveCount(0);
  await settings.getByLabel('Select network automatically').uncheck();
  await expect(settings.getByRole('combobox', { name: 'Local network' })).toContainText('browser-fixture');
  const port = settings.getByLabel('LAN port', { exact: true });
  await expect.poll(async () => lanStatusSchema.parse(await page.request.get('/api/application/lan').then(response => response.json())).settings.automatic).toBe(false);
  const portWrites: number[] = [];
  page.on('request', request => {
    if (request.url().endsWith('/api/application/lan') && request.method() === 'PUT') portWrites.push(request.postDataJSON().port);
  });
  await port.fill('80');
  await port.blur();
  await expect(port).toHaveAccessibleDescription(/Enter a whole number/);
  await expect(port).toHaveValue('80');
  expect(await port.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(false);
  await port.fill('');
  await port.press('4');
  await port.press('1');
  await port.press('7');
  await port.press('4');
  await expect.poll(async () => lanStatusSchema.parse(await page.request.get('/api/application/lan').then(response => response.json())).settings.port).toBe(4174);
  expect(portWrites).toEqual([4174]);
  let statusReadHeld = false, statusReadReleased = false;
  let releaseStatusRead: () => void = () => {};
  const heldRead = new Promise<void>(resolve => { releaseStatusRead = resolve; });
  let releaseEnable!: () => void;
  const heldEnable = new Promise<void>(resolve => { releaseEnable = resolve; });
  await page.route('**/api/application/lan', async route => {
    if (route.request().method() === 'PUT') await heldEnable;
    if (route.request().method() !== 'GET' || statusReadHeld) { await route.continue(); return; }
    statusReadHeld = true;
    await heldRead;
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Obsolete status-read failure' }) });
    statusReadReleased = true;
  });
  try {
    await expect.poll(() => statusReadHeld, { timeout: 8000 }).toBe(true);
    await turnOn.click();
    await expect(turnOn).toBeDisabled();
    await expect(settings.getByText('Off', { exact: true })).toBeVisible();
    await expect(settings.getByRole('img')).toHaveCount(0);
    await expect(download).toBeHidden();
    releaseEnable();
    await expect(settings.getByRole('textbox', { name: 'Address to bookmark' })).toHaveValue('https://ore-browser.local:4174');
  } finally { releaseEnable(); releaseStatusRead(); }
  await expect.poll(() => statusReadReleased).toBe(true);
  await expect(page.getByRole('alert')).toHaveCount(0);
  const status = lanStatusSchema.parse(await page.request.get('/api/application/lan').then(response => response.json()));
  if (status.runtime.state !== 'listening') throw new Error('LAN listener did not start.');
  const lanUrl = status.runtime.url;
  await expect(settings.getByRole('textbox', { name: 'Address to bookmark' })).toHaveValue(lanUrl);
  await expect(settings.getByRole('textbox', { name: 'Address to bookmark' })).toHaveAttribute('readonly', '');
  await expect(download).toBeVisible();
  await settings.getByText('iPhone instructions', { exact: true }).click();
  await expect(settings.getByText(/enable full trust/)).toBeVisible();
  await expect(settings.getByText(/Menu names vary/)).toBeHidden();
  await settings.getByText('Android instructions', { exact: true }).click();
  await expect(settings.getByText(/Menu names vary/)).toBeVisible();
  await expect(settings.getByRole('textbox', { name: /Local IPv4/ })).toBeHidden();
  await settings.getByText('Can’t connect?', { exact: true }).click();
  await expect(settings.getByRole('textbox', { name: /Local IPv4/ })).toHaveValue('https://127.0.0.1:4174');
  await expect(settings.getByRole('textbox', { name: /Local IPv4/ })).toHaveAttribute('readonly', '');
  await expect(settings).toContainText('Address to bookmark');
  await expect(settings).toContainText('try this if the hostname does not work');
  // No routing or header rewriting: browser cookies and Origin belong to the
  // actual numeric URL and the request passes through the LAN listener.
  const downloadEvent = page.waitForEvent('download');
  await settings.getByRole('link', { name: 'Download ORE root certificate' }).click();
  const downloaded = await downloadEvent;
  const ca = new X509Certificate(await readFile((await downloaded.path())!));
  expect(ca.ca).toBe(true);
  const address = new URL(status.runtime.ipv4Url);
  const spki = await new Promise<string>((resolve, reject) => {
    const socket = connect({ host: address.hostname, port: Number(address.port), ca: ca.toString() }, () => {
      const peer = socket.getPeerX509Certificate()!;
      resolve(createHash('sha256').update(peer.publicKey.export({ type: 'spki', format: 'der' })).digest('base64'));
      socket.end();
    });
    socket.on('error', reject);
  });
  // Chromium trusts only this test leaf; the native TLS connection above verified
  // the actual chain and IP against the certificate from the desktop download.
  const phoneBrowser = await browser.browserType().launch({ args: [
    `--ignore-certificate-errors-spki-list=${spki}`,
    `--host-resolver-rules=MAP ${new URL(lanUrl).hostname} 127.0.0.1`,
  ] });
  const numericContext = await phoneBrowser.newContext();
  try {
    const numeric = await numericContext.newPage();
    await numeric.goto(status.runtime.ipv4Url);
    await numeric.getByLabel('Owner password').fill('browser-synthetic-password');
    await numeric.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(numeric.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
    await numeric.close();
    const numericUrl = status.runtime.ipv4Url;
    const sessionCookie = (await numericContext.cookies(numericUrl)).find(cookie => cookie.name === 'session');
    if (!sessionCookie) throw new Error('Missing LAN session cookie');
    const tomorrow = Math.floor(Date.now() / 1000) + 86_400;
    await numericContext.addCookies([{ ...sessionCookie, expires: tomorrow }]);
    const reopened = await numericContext.newPage();
    await reopened.goto(numericUrl);
    await expect(reopened.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
    const renewed = (await numericContext.cookies(numericUrl)).find(cookie => cookie.name === 'session');
    expect(renewed, 'Reopening renews the stored cookie without signing in again').toMatchObject({
      value: sessionCookie.value, httpOnly: true, secure: true, sameSite: 'Strict',
    });
    expect(renewed?.expires).toBeGreaterThan(tomorrow + 28 * 86_400);
    await navigateWorkspace(reopened, 'Settings');
    await expect(reopened.getByRole('heading', { name: 'Import backup', exact: true })).toBeVisible();
    await expect(reopened.getByRole('heading', { name: 'Save backup', exact: true })).toHaveCount(0);
    await expect(reopened.getByRole('button', { name: 'Wipe application data', exact: true })).toHaveCount(0);
    await navigateWorkspace(reopened, 'Libraries');
    await selectLibraryCategory(reopened, 'Connections');
    const card = reopened.getByRole('article').filter({ has: reopened.getByRole('heading', { name: 'LAN browser model', exact: true }) });
    await (await openLibraryActions(reopened, card)).getByRole('menuitem', { name: 'Export...', exact: true }).click();
    const dialog = reopened.getByRole('dialog', { name: 'Export Connection', exact: true });
    await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
    await expect(dialog.getByLabel('Include API key')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    const created = await reopened.evaluate(async () => {
      const response = await fetch('/api/chats', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        title: 'Direct IPv4 browser story', targetInputTokens: 10000, connectionId: null, promptId: 'default', characterId: null, personaId: null,
      }) });
      return { status: response.status, body: await response.json() };
    });
    expect(created.status).toBe(200);
    const title = await reopened.evaluate(async id => {
      const response = await fetch(`/api/chats/${id}`);
      return (await response.json()).settings.title;
    }, created.body.id);
    expect(title).toBe('Direct IPv4 browser story');
  } finally { await numericContext.close(); }
  await page.screenshot({ path: testInfo.outputPath('lan-settings-desktop.png'), fullPage: true });
  await page.reload();
  await navigateWorkspace(page, 'Settings');
  await expect(turnOff).toBeEnabled();
  await expect(download).toBeHidden();
  await expect(settings.getByRole('img', { name: /QR code/ })).toBeVisible();

  const context = await phoneBrowser.newContext({ viewport: { width: 390, height: 844 } });
  const phone = await context.newPage();
  try {
    await phone.goto(lanUrl);
    expect(await phone.evaluate(() => window.isSecureContext)).toBe(true);
    expect(await phone.evaluate(() => typeof crypto.randomUUID)).toBe('function');
    await phone.getByLabel('Owner password').fill('browser-synthetic-password');
    await phone.getByRole('button', { name: 'Sign in', exact: true }).click();
    await navigateWorkspace(phone, 'Libraries');
    await phone.getByRole('article').filter({ has: phone.getByRole('heading', { name: 'LAN browser proof', exact: true }) }).click();
    await phone.getByLabel('Your next turn').fill('I open the gate from my phone.');
    await phone.reload();
    await expect(phone.getByLabel('Your next turn')).toHaveValue('I open the gate from my phone.');
    await phone.getByRole('button', { name: 'Send', exact: true }).click();
    const state = () => page.request.get(`/api/chats/${chat.id}`).then(response => response.json() as Promise<ChatSnapshot>);
    await expect.poll(async () => (await state()).turns[0]?.complete).toBe(true);
    await phone.reload();
    await expect(phone.getByRole('article', { name: 'Turn 1', exact: true })).toContainText('The lantern flickers.');
    await navigateWorkspace(phone, 'Settings');
    const phoneSettings = phone.getByRole('region', { name: 'Phone access', exact: true });
    await expect(phoneSettings.getByRole('link', { name: 'Download ORE root certificate' })).toHaveCount(0);
    await phone.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Access', exact: true }).click();
    await expect(phoneSettings).toContainText('Connected over HTTPS');
    await expect(phone.getByRole('region', { name: 'ChatGPT', exact: true })).toHaveCount(0);
    await expect(phoneSettings).toContainText('Manage phone access from ORE’s local address');
    await expect(phoneSettings.getByRole('button')).toHaveCount(0);
    await expect(phoneSettings.getByRole('checkbox')).toHaveCount(0);
    await expect(phoneSettings.getByRole('img')).toHaveCount(0);
    await expect(phoneSettings.getByRole('textbox', { name: 'Address to bookmark' })).toHaveValue(lanUrl);
    for (const theme of themeSchema.options) {
      await setAppearance({ theme });
      await expect(phone.locator('html')).toHaveAttribute('data-theme', theme);
      await phoneSettings.screenshot({ path: testInfo.outputPath(`phone-readonly-${theme}.png`) });
    }
    await phoneSettings.getByText('Connection details', { exact: true }).click();
    await expect(phoneSettings.getByRole('textbox', { name: 'Local subnet' })).toHaveValue(status.runtime.subnet);
    await expect(phoneSettings.getByRole('textbox', { name: 'Local IPv4 address' })).toHaveValue(status.runtime.ipv4Url);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await phone.screenshot({ path: testInfo.outputPath('lan-settings-phone.png'), fullPage: true });
  } finally {
    await phoneBrowser.close();
    await turnOff.click();
    await expect(settings.locator('input[readonly]')).toHaveCount(0);
  }
  await settings.getByText('Certificate details', { exact: true }).click();
  const fingerprint = settings.locator('.lan-fingerprint code');
  const previousFingerprint = await fingerprint.innerText();
  await settings.getByRole('button', { name: 'Replace certificate' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(fingerprint).toHaveText(previousFingerprint);
  await settings.getByRole('button', { name: 'Replace certificate' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Replace certificate' }).click();
  await expect(fingerprint).not.toHaveText(previousFingerprint);
  await settings.getByRole('button', { name: 'Delete certificate and disable LAN' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete certificate and disable LAN' }).click();
  await expect(turnOn).toHaveCount(0);
  await settings.getByRole('button', { name: 'Create certificate', exact: true }).click();
  await expect(turnOn).toBeEnabled();
  await expect(download).toBeVisible();
  await expect(settings.getByRole('img')).toHaveCount(0);
  await setup.click();
  await expect(download).toBeHidden();
  expect(lanStatusSchema.parse(await page.request.get('/api/application/lan').then(response => response.json())).runtime.state).toBe('off');
  await network.click();
  await settings.getByLabel('Select network automatically').check();
  await expect(settings.getByRole('combobox', { name: 'Local network' })).toHaveCount(0);
  await expect(settings.getByLabel('LAN port', { exact: true })).toHaveCount(0);
  await expect.poll(async () => lanStatusSchema.parse(await page.request.get('/api/application/lan').then(response => response.json())).settings)
    .toEqual({ enabled: false, automatic: true, interfaceId: null, port: 3000 });
  await page.reload();
  await navigateWorkspace(page, 'Settings');
  await network.click();
  await expect(settings.getByLabel('Select network automatically')).toBeChecked();
  await expect(settings.getByLabel('LAN port', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('lan-settings-automatic.png'), fullPage: true });
});


async function freeLanPort() {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing LAN test port');
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}

test('Windows bookmark appears after publication recovers while IPv4 stays available', async ({ page }, testInfo) => {
  test.setTimeout(85_000);
  const attempts: { name: string; closed: boolean; report: (name: string | null) => void }[] = [];
  const app = await startBrowserApp(0, { publishHostname(_binding, _port, label, onChange) {
    const attempt = { name: `${label}.local`, closed: false, report: onChange };
    attempts.push(attempt);
    return { async close() { attempt.closed = true; } };
  } });
  try {
    app.setLanHostname('fixture-pc');
    await page.goto(app.url);
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
    await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
    const headers = { Origin: app.url };
    const lan = `${app.url}/api/application/lan`;
    const before = lanStatusSchema.parse(await page.request.get(lan).then(response => response.json()));
    const port = await freeLanPort();
    const enabled = await page.request.put(lan, { headers, data: { revision: before.revision, enabled: true, automatic: false, interfaceId: before.interfaces[0].id, port } });
    expect(enabled.ok(), await enabled.text()).toBe(true);

    await navigateWorkspace(page, 'Settings');
    const categories = page.getByRole('navigation', { name: 'Settings categories' });
    await categories.getByRole('button', { name: 'Access', exact: true }).click();
    const settings = page.locator('.lan-settings');
    const numericUrl = `https://127.0.0.1:${port}`;
    await expect(settings.getByRole('textbox', { name: 'Local IPv4 address' })).toHaveValue(numericUrl);
    await expect(settings.getByRole('textbox', { name: 'Address to bookmark' })).toHaveCount(0);
    await settings.getByRole('button', { name: 'Review warnings' }).click();
    const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
    await expect(warning).toContainText('ORE is preparing the address you can bookmark.');
    expect(attempts).toHaveLength(1);
    const first = attempts[0];
    expect(first.name).toMatch(/^ore-[0-9a-f]{12}\.local$/);
    first.report(null);
    await expect(warning).toContainText('Use the local IPv4 address while ORE retries.', { timeout: 8000 });
    expect((await page.request.get(`${numericUrl}/api/session`, { ignoreHTTPSErrors: true })).ok()).toBe(true);
    await page.keyboard.press('Escape');

    await categories.getByRole('button', { name: 'Interface', exact: true }).click();
    await page.getByRole('combobox', { name: 'Interface language' }).click();
    await page.getByRole('option', { name: 'Русский', exact: true }).click();
    await page.getByRole('navigation', { name: 'Разделы настроек' }).getByRole('button', { name: 'Доступ', exact: true }).click();
    await settings.getByRole('button', { name: 'Посмотреть предупреждения' }).click();
    const translated = page.getByRole('dialog', { name: 'Предупреждение', exact: true });
    await expect(translated).toContainText('Не удалось опубликовать сетевое имя ORE.');
    const appearance = `${app.url}/api/application/appearance`;
    for (const theme of themeSchema.options) {
      const current = appearanceStatusSchema.parse(await page.request.get(appearance).then(response => response.json()));
      const changed = await page.request.put(appearance, { headers, data: { revision: current.revision, settings: { ...current.settings, theme } } });
      expect(changed.ok()).toBe(true);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(translated.getByRole('button')).toBeInViewport();
        expect(await translated.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        await translated.screenshot({ path: testInfo.outputPath(`publication-failed-${theme}-${width}.png`) });
      }
    }

    await expect.poll(() => attempts.length, { timeout: 40_000 }).toBeGreaterThan(1);
    expect(first.closed).toBe(true);
    const retry = attempts[attempts.length - 1];
    expect(retry.name).toBe(first.name);
    await expect(translated).toContainText('ORE готовит адрес для закладки.', { timeout: 8000 });
    retry.report(retry.name);
    await expect(settings.getByRole('textbox', { name: 'Адрес для закладки' })).toHaveValue(`https://${first.name}:${port}`, { timeout: 8000 });
    await expect(translated).toHaveCount(0);
    await expect(settings.getByRole('button', { name: 'Посмотреть предупреждения' })).toHaveCount(0);
    await settings.getByText('Не удаётся подключиться?', { exact: true }).click();
    await expect(settings.getByRole('textbox', { name: /Локальный IPv4/ })).toHaveValue(numericUrl);
  } finally {
    try { await page.context().close(); }
    finally { await app.close(); }
  }
});

for (const theme of themeSchema.options) for (const width of [1440, 390]) {
  isolatedTest(`LAN addresses, hostname failure and mounted languages in ${theme} at ${width}px`, async ({ page, browserApp }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
    await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
    const headers = { Origin: browserApp.url };
    const read = async () => lanStatusSchema.parse(await page.request.get('/api/application/lan').then(response => response.json()));
    const appearance = await page.request.get('/api/application/appearance').then(response => response.json());
    const themed = await page.request.put('/api/application/appearance', { headers, data: { revision: appearance.revision, settings: { ...appearance.settings, theme } } });
    expect(themed.ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const port = await freeLanPort();
    browserApp.setLanHostname('ore-' + 'w'.repeat(59));
    const save = async (enabled: boolean, activePort = port) => {
      const before = await read();
      const response = await page.request.put('/api/application/lan', { headers, data: { revision: before.revision, enabled, automatic: false, interfaceId: before.interfaces[0].id, port: activePort } });
      expect(response.ok(), await response.text()).toBe(true);
    };
    await navigateWorkspace(page, 'Settings');
    await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Access', exact: true }).click();
    // Keep the region locator valid while the mounted interface changes languages.
    const settings = page.locator('.lan-settings');
    await expect(settings.getByRole('button', { name: 'Turn on phone access' })).toBeEnabled();
    await settings.screenshot({ path: testInfo.outputPath('first-use.png') });
    await settings.getByText('Prepare a phone while access is off').click();
    await settings.getByRole('button', { name: 'Create certificate', exact: true }).click();
    await expect(settings.getByRole('link', { name: 'Download ORE root certificate' })).toBeVisible();
    expect((await read()).runtime.state).toBe('off');
    await navigateWorkspace(page, 'Libraries');
    await save(true);
    try {
      await navigateWorkspace(page, 'Settings');
      await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Access', exact: true }).click();
      await expect(settings.getByRole('textbox', { name: 'Address to bookmark', exact: true })).toHaveValue(`https://ore-${'w'.repeat(59)}.local:${port}`);
      await expect(settings.getByRole('textbox', { name: /Local IPv4/ })).toBeHidden();
      await settings.screenshot({ path: testInfo.outputPath('returning-desktop.png') });
      const qr = settings.getByRole('img', { name: 'QR code for the phone’s HTTPS address' });
      const bookmark = settings.getByRole('textbox', { name: 'Address to bookmark' });
      async function expectAddressLayout(stacked: boolean) {
        const qrBox = (await qr.boundingBox())!;
        const addressBox = (await bookmark.boundingBox())!;
        if (stacked) expect(addressBox.y).toBeGreaterThanOrEqual(qrBox.y + qrBox.height);
        else expect(addressBox.x).toBeGreaterThanOrEqual(qrBox.x + qrBox.width);
      }
      await expectAddressLayout(width === 390);
      if (width === 390 && theme === 'dark') {
        const gutter = width - (await settings.boundingBox())!.width;
        for (const panelWidth of [512, 513]) {
          await page.setViewportSize({ width: panelWidth + gutter, height: 1000 });
          await expectAddressLayout(panelWidth === 512);
        }
        await page.setViewportSize({ width, height: 1000 });
      }
      await settings.getByText('Can’t connect?', { exact: true }).click();
      await settings.getByText('Set up a new phone', { exact: true }).click();
      await expect(settings.getByRole('textbox', { name: /Local IPv4/ })).toHaveValue(`https://127.0.0.1:${port}`);
      const certificate = settings.getByRole('link', { name: 'Download ORE root certificate' });
      await expect(certificate).toBeVisible();
      const manage = settings.locator('details').filter({ has: page.getByText('Certificate details', { exact: true }) });
      await manage.locator('summary').click();
      await expect(manage.getByRole('button', { name: 'Replace certificate' })).toBeVisible();
      await expect(manage.getByRole('button', { name: 'Delete certificate and disable LAN' })).toBeVisible();
      await manage.screenshot({ path: testInfo.outputPath('certificate-controls.png') });
      await expect.poll(() => qr.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
      const subnet = settings.getByRole('textbox', { name: 'Local subnet', exact: true });
      await expect(subnet).toBeVisible();
      await expect(subnet).toHaveAccessibleDescription(/VPN/);
      await expect(subnet).toHaveValue('127.0.0.0/8');
      await expect(subnet).toHaveAttribute('readonly', '');
      await subnet.focus();
      await subnet.press('ControlOrMeta+A');
      expect(await subnet.evaluate((input: HTMLInputElement) => input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0))).toBe('127.0.0.0/8');
      const windows = process.platform === 'win32';
      const firewall = settings.locator('.lan-firewall');
      if (!windows && process.platform !== 'linux') {
        await expect(firewall).toHaveCount(0);
        // Exercise Linux presentation on macOS while retaining the actual listener metadata.
        await page.route('**/api/application/lan', async route => {
          const response = await route.fetch();
          await route.fulfill({ response, json: { ...await response.json(), firewallHelp: 'linux' } });
        });
      }
      const firewallRule = windows ? firewall.locator('p').last() : firewall.locator('code').first();
      const rule = (port: number) => `allow in on browser-fixture proto tcp from 127.0.0.0/8 to any port ${port}`;
      await firewall.getByText(windows ? 'Windows firewall troubleshooting' : 'Linux firewall troubleshooting', { exact: true }).click();
      await expect(firewallRule).toContainText(windows ? `TCP connections at 127.0.0.1 on port ${port}` : `sudo ufw ${rule(port)}`);
      if (!windows) {
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        for (const [name, command] of [['Copy allow command', `sudo ufw ${rule(port)}`], ['Copy undo command', `sudo ufw delete ${rule(port)}`]]) {
          await firewall.getByRole('button', { name, exact: true }).click();
          await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(command);
        }
      }
      await firewall.screenshot({ path: testInfo.outputPath('firewall-en.png') });
      await expect(settings).toContainText('Address to bookmark');
      await expect(settings).toContainText('try this if the hostname does not work');
      await settings.getByRole('textbox', { name: 'Address to bookmark', exact: true }).focus();
      await expect(settings.getByRole('textbox', { name: 'Address to bookmark', exact: true })).toBeFocused();
      expect(await settings.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await qr.scrollIntoViewIfNeeded();
      await expect(qr).toBeInViewport();
      await settings.screenshot({ path: testInfo.outputPath('addresses-en.png') });
      const language = page.getByRole('combobox', { name: 'Interface language', exact: true });
      await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Interface', exact: true }).click();
      await language.click();
      await page.getByRole('option', { name: 'Русский', exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
      await page.getByRole('navigation', { name: 'Разделы настроек' }).getByRole('button', { name: 'Доступ', exact: true }).click();
      await expect(settings.getByRole('textbox', { name: 'Адрес для закладки', exact: true })).toHaveValue(`https://ore-${'w'.repeat(59)}.local:${port}`);
      await expect(settings).toContainText('Адрес для закладки');
      await expect(settings).toContainText('попробуйте, если адрес по имени не работает');
      await expect(settings.getByRole('textbox', { name: 'Локальная подсеть' })).toHaveAccessibleDescription(/VPN/);
      await expect(settings.getByRole('link', { name: 'Скачать корневой сертификат ORE' })).toBeVisible();
      if (!await firewallRule.isVisible()) await firewall.getByText(windows ? 'Брандмауэр в Windows' : 'Брандмауэр в Linux', { exact: true }).click();
      await expect(firewallRule).toBeVisible();
      await expect(firewallRule).toContainText(windows ? `127.0.0.1 и порт ${port}` : rule(port));
      await settings.getByRole('textbox', { name: /Локальный IPv4/ }).focus();
      expect(await settings.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await settings.getByRole('img', { name: 'QR-код с HTTPS-адресом для телефона' }).scrollIntoViewIfNeeded();
      await settings.screenshot({ path: testInfo.outputPath('addresses-ru.png') });
      // A real rebind changes metadata. Polling must show IP-only service and
      // remove the old hostname without requiring a page reload.
      browserApp.setLanHostname(null);
      const fallbackPort = await freeLanPort();
      await save(true, fallbackPort);
      await expect(settings.getByRole('textbox', { name: 'Адрес локального IPv4', exact: true })).toHaveValue(`https://127.0.0.1:${fallbackPort}`, { timeout: 8000 });
      await expect(firewallRule).toContainText(windows ? `127.0.0.1 и порт ${fallbackPort}` : rule(fallbackPort));
      await expect(settings.getByRole('textbox', { name: 'Адрес для закладки', exact: true })).toHaveCount(0);
      if (!windows) await expect(firewall.locator('code').last()).toHaveText(`sudo ufw delete ${rule(fallbackPort)}`);
      const fallbackQr = settings.getByRole('img', { name: 'QR-код с HTTPS-адресом для телефона' });
      expect(new URL(await fallbackQr.getAttribute('src') ?? '', browserApp.url).searchParams.get('url')).toBe(`https://127.0.0.1:${fallbackPort}`);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await settings.getByRole('button', { name: 'Посмотреть предупреждения', exact: true }).click();
      const warning = page.getByRole('dialog', { name: 'Предупреждение', exact: true });
      await expect(warning).toContainText('Не удалось прочитать локальное имя компьютера');
      await warning.screenshot({ path: testInfo.outputPath('hostname-unavailable-ru.png') });
      await page.keyboard.press('Escape');
      await page.getByRole('navigation', { name: 'Разделы настроек' }).getByRole('button', { name: 'Интерфейс', exact: true }).click();
      await page.getByRole('combobox', { name: 'Язык интерфейса', exact: true }).click();
      await page.getByRole('option', { name: 'English', exact: true }).click();
      await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Access', exact: true }).click();
      await settings.getByRole('button', { name: 'Review warnings', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'Warning', exact: true })).toContainText('The computer’s local hostname could not be read');
      await page.keyboard.press('Escape');
      await expect(settings.getByRole('textbox', { name: /Local IPv4/ })).toHaveValue(`https://127.0.0.1:${fallbackPort}`);
      await page.reload();
      await navigateWorkspace(page, 'Settings');
      await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Access', exact: true }).click();
      await expect(settings.getByRole('textbox', { name: /Local IPv4/ })).toHaveValue(`https://127.0.0.1:${fallbackPort}`);
      await save(false);
      await expect(settings.locator('input[readonly]')).toHaveCount(0, { timeout: 8000 });
      await expect(settings.locator('img.lan-qr')).toHaveCount(0);
      await expect(settings.getByText(/VPN/)).toHaveCount(0);
      const off = await read();
      await page.route('**/api/application/lan', route => route.fulfill({ json: { ...off, settings: { ...off.settings, enabled: true }, runtime: { state: 'unavailable', message: 'Synthetic unavailable transport' } } }));
      await expect(page.getByRole('alert')).toContainText('Synthetic unavailable transport', { timeout: 8000 });
      await expect(settings.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
      await expect(settings.getByRole('img')).toHaveCount(0);
      await settings.getByText('Set up a new phone', { exact: true }).click();
      await settings.getByText('Can’t connect?', { exact: true }).click();
      await expect(settings.locator('input[readonly]')).toHaveCount(0);
      await expect(settings.getByRole('link', { name: 'Download ORE root certificate' })).toBeVisible();
      await expect(settings.getByText(/VPN/)).toBeVisible();
      await settings.screenshot({ path: testInfo.outputPath('transport-unavailable-en.png') });
    } finally { await save(false); }
  });
}
