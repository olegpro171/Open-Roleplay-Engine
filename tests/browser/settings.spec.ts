import { expectCurrentWorkspace, navigateWorkspace } from './workspace-navigation';
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { appearanceStatusSchema, themeSchema, type AppearanceStatus } from '../../src/shared/appearance';

const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

for (const theme of themeSchema.options) for (const width of [1440, 390]) test(`settings save feedback stays quiet until one second and recovers in ${theme} at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 850 });
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  const path = '/api/application/appearance';
  const read = async () => appearanceStatusSchema.parse(await page.request.get(path).then(response => response.json()));
  const save = (revision: number, settings: AppearanceStatus['settings']) => page.request.put(path, {
    headers: { Origin: new URL(page.url()).origin }, data: { revision, settings },
  });
  const initial = await read();
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Chats & presets', exact: true }).click();
  const section = page.getByRole('region', { name: 'Chat appearance', exact: true });
  const checkbox = section.getByRole('checkbox', { name: 'Display character picture in chat.', exact: true });
  await expect(checkbox).toBeEnabled();
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  let release = () => {};
  let gate: Promise<void>;
  const hold = () => { gate = new Promise<void>(resolve => { release = resolve; }); };
  let failure: 'http' | 'network' | null = null;
  let writes = 0;
  hold();
  await page.route(`**${path}`, async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    writes++;
    const outcome = failure;
    await gate;
    if (outcome === 'http') await route.fulfill({ status: 503, json: { message: 'Synthetic save failure' } });
    else if (outcome === 'network') await route.abort('connectionreset');
    else await route.continue();
  });
  try {
    expect((await save(initial.revision, { ...initial.settings, theme })).ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const warning = section.getByRole('alert');
    const progress = section.getByRole('status');
    await checkbox.scrollIntoViewIfNeeded();
    const before = await checkbox.boundingBox();
    await checkbox.setChecked(!initial.settings.displayCharacterPicture);
    await expect.poll(() => writes).toBe(1);
    await page.clock.runFor(999);
    await expect(section.getByRole('status')).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await checkbox.boundingBox()).toEqual(before);
    release();
    await expect.poll(async () => (await read()).settings.displayCharacterPicture).toBe(!initial.settings.displayCharacterPicture);
    await page.clock.runFor(1);
    await expect(page.getByRole('alert')).toHaveCount(0);

    hold();
    await checkbox.setChecked(initial.settings.displayCharacterPicture);
    await expect.poll(() => writes).toBe(2);
    await page.clock.runFor(999);
    await expect(progress).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.clock.runFor(1);
    await expect(progress).toHaveText('Applying changes...');
    await expect(progress).toBeInViewport({ ratio: 1 });
    await expect(checkbox).toBeInViewport({ ratio: 1 });
    await expect(checkbox).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('slow-settings-save.png') });
    release();
    await expect(progress).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect((await read()).settings.displayCharacterPicture).toBe(initial.settings.displayCharacterPicture);

    hold();
    failure = width === 1440 ? 'http' : 'network';
    await checkbox.setChecked(!initial.settings.displayCharacterPicture);
    await expect.poll(() => writes).toBe(3);
    release();
    await expect(warning).toContainText('Couldn’t apply settings');
    if (failure === 'http') await expect(warning).toContainText('Synthetic save failure');
    await expect(warning.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    await expect(warning).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath('failed-settings-save.png') });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(checkbox).toBeChecked({ checked: !initial.settings.displayCharacterPicture });
    expect((await read()).settings.displayCharacterPicture).toBe(initial.settings.displayCharacterPicture);
    hold();
    failure = null;
    await warning.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect.poll(() => writes).toBe(4);
    await page.clock.runFor(999);
    await expect(page.getByRole('alert')).toHaveCount(0);
    release();
    await expect.poll(async () => (await read()).settings.displayCharacterPicture).toBe(!initial.settings.displayCharacterPicture);
    await page.clock.runFor(1001);
    await expect(page.getByRole('alert')).toHaveCount(0);
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
    const current = await read();
    const restored = await save(current.revision, initial.settings);
    expect(restored.ok()).toBe(true);
  }
});

for (const width of [1440, 801, 800, 390, 320]) {
  test(`application settings shares the workspace and scrolls categories at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 700 });
    const session = await page.request.get('/api/session').then(response => response.json());
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
    const navigation = page.getByRole('navigation', { name: 'Workspace' });
    await navigateWorkspace(page, 'Libraries');
    const librarySidebar = width > 800 ? await page.locator('.library-sidebar').boundingBox() : null;
    const libraryContent = await page.locator('.library-panel').boundingBox();
    await navigateWorkspace(page, 'Settings');
    await expectCurrentWorkspace(page, 'Settings');
    await expect(page.getByRole('heading', { name: 'Data backup', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^(Save (chat|LAN)|Reload )/ })).toHaveCount(0);
    const categories = page.getByRole('navigation', { name: 'Settings categories' });
    const content = page.locator('.settings-panel');
    const categoryOrder = ['Interface', 'Chats & presets', 'Access', 'Data'];
    const currentCategory = categories.locator('[aria-current="location"]');
    await expect(currentCategory).toHaveText('Interface');
    const sidebarBox = await page.locator('.library-sidebar').boundingBox();
    const contentBox = await content.boundingBox();
    if (!libraryContent || !sidebarBox || !contentBox) throw new Error('Missing workspace bounds');
    expect(contentBox.x).toBe(libraryContent.x);
    expect(contentBox.width).toBe(libraryContent.width);
    if (width > 800) {
      if (!librarySidebar) throw new Error('Missing desktop Library sidebar');
      expect(sidebarBox.x).toBe(librarySidebar.x);
      expect(sidebarBox.width).toBe(librarySidebar.width);
      expect(contentBox.x).toBeGreaterThanOrEqual(sidebarBox.x + sidebarBox.width);
    } else {
      expect(sidebarBox.x).toBe(libraryContent.x);
      expect(sidebarBox.width).toBe(libraryContent.width);
      expect(contentBox.y).toBeGreaterThanOrEqual(sidebarBox.y + sidebarBox.height);
    }

    const save = await page.getByRole('button', { name: 'Save...', exact: true }).boundingBox();
    const importHeading = await page.getByRole('heading', { name: 'Import backup', exact: true }).boundingBox();
    if (!save || !importHeading) throw new Error('Missing backup controls');
    expect(save.width).toBeLessThan(200);
    expect(save.height).toBeLessThan(60);
    expect(importHeading.y).toBeGreaterThan(save.y + save.height);
    await expect(page.getByRole('button', { name: 'Select file...', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await content.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`settings-${width}.png`) });
    const appearancePath = '/api/application/appearance';
    const readAppearance = async () => appearanceStatusSchema.parse(await page.request.get(appearancePath).then(response => response.json()));
    const initialAppearance = await readAppearance();
    try {
      for (const theme of themeSchema.options) {
        const current = await readAppearance();
        expect((await page.request.put(appearancePath, { headers: { Origin: 'http://127.0.0.1:4173' }, data: {
          revision: current.revision, settings: { ...current.settings, theme },
        } })).ok()).toBe(true);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        for (const category of categoryOrder) {
          await categories.getByRole('button', { name: category, exact: true }).click();
          if (category === 'Chats & presets') await expect(page.getByLabel('Default character speech color', { exact: true })).toBeVisible();
          const section = page.getByRole('region', { name: category, exact: true });
          await expect(section.getByRole('heading', { name: category, exact: true })).toBeInViewport();
          await expect(currentCategory).toHaveText(category);
          await expect(currentCategory).toBeInViewport({ ratio: 0.95 });
          expect(await content.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
          await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`settings-${category}-${theme}-${width}.png`) });
          if (category === 'Chats & presets') {
            const slider = page.getByRole('slider', { name: 'Chat text size', exact: true });
            const size = section.locator('.settings-row').filter({ has: slider });
            await expect(section.getByRole('heading', { name: 'Chat text size', exact: true })).toHaveCount(0);
            await expect(size.getByText(/^Chat text size \d+%$/)).toBeVisible();
            await expect(slider).toHaveAccessibleDescription(/Default: 100%/);
            await size.screenshot({ path: testInfo.outputPath(`text-size-${theme}-${width}.png`) });
            const preview = section.getByRole('region', { name: 'Chat text preview', exact: true });
            await preview.screenshot({ path: testInfo.outputPath(`chat-preview-${theme}-${width}.png`) });
            await expect(preview).toBeInViewport({ ratio: 0.99 });
            await section.getByRole('group', { name: 'Default speech colors', exact: true }).screenshot({
              path: testInfo.outputPath(`settings-speech-colors-${theme}-${width}.png`),
            });
          }
        }
      }
    } finally {
      const current = await readAppearance();
      expect((await page.request.put(appearancePath, { headers: { Origin: 'http://127.0.0.1:4173' }, data: {
        revision: current.revision, settings: initialAppearance.settings,
      } })).ok()).toBe(true);
    }

    const pageNode = await content.elementHandle();
    await expect(categories.getByRole('button')).toHaveText(categoryOrder);
    await expect(content.getByRole('heading', { level: 2 })).toHaveText([...categoryOrder, 'About ORE']);
    await categories.getByRole('button', { name: 'Data', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Data', exact: true })).toBeFocused();
    const dataGroup = page.getByRole('region', { name: 'Data', exact: true });
    await expect(dataGroup.getByRole('button', { name: 'Wipe application data', exact: true })).toBeVisible();
    expect(await pageNode?.evaluate(node => node.isConnected)).toBe(true);
    await expect(navigation).toBeInViewport();
    await content.evaluate(panel => { panel.scrollTop = panel.scrollHeight; });
    await expect(page.getByRole('heading', { name: 'About ORE', exact: true })).toBeInViewport();
    await expect(page.getByText(commit, { exact: true })).toBeVisible();
    await expect(page.locator('.about-version dt')).toHaveText(['Commit', 'Database schema', 'Node runtime', 'Platform']);
    expect(await content.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`about-${width}.png`) });
    const backupCategory = categories.getByRole('button', { name: 'Data', exact: true });
    await backupCategory.focus();
    await backupCategory.press('Enter');
    await expect(page.getByRole('heading', { name: 'Data', exact: true })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Save...', exact: true })).toBeInViewport();
    await expect(currentCategory).toHaveText('Data');
    const sidebarBeforeScroll = await categories.boundingBox();
    await content.evaluate(panel => { panel.scrollTop = 0; });
    await expect(currentCategory).toHaveText('Interface');
    await expect(currentCategory).toBeInViewport({ ratio: 0.95 });
    expect(await categories.boundingBox()).toEqual(sidebarBeforeScroll);
    await page.getByRole('heading', { name: 'Chat behavior', exact: true }).evaluate(heading => heading.scrollIntoView({ block: 'start' }));
    await expect(currentCategory).toHaveText('Chats & presets');
    await expect(navigation).toBeInViewport();
    await content.evaluate(panel => { panel.scrollTop = panel.scrollHeight; });
    await expect(currentCategory).toHaveText('Data');
    await expect(currentCategory).toBeInViewport({ ratio: 0.95 });
    if (width === 801) {
      await page.setViewportSize({ width, height: 430 });
      await content.evaluate(panel => { panel.scrollTop = panel.scrollHeight; });
      await expect(currentCategory).toHaveText('Data');
      await expect(currentCategory).toBeInViewport({ ratio: 0.95 });
    }
  });
}

test('rapid settings edits survive delayed saves and leaving or reopening Settings', async ({ page }) => {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Libraries', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Chats', exact: true }).getByRole('button', { name: 'New chat', exact: true })).toBeVisible();
  const path = '/api/application/appearance';
  const initial = appearanceStatusSchema.parse(await page.request.get(path).then(response => response.json()));
  const navigation = page.getByRole('navigation', { name: 'Workspace' });
  await navigation.getByRole('button', { name: 'Settings', exact: true }).click();
  const section = page.getByRole('region', { name: 'Chat appearance', exact: true });
  const checkbox = section.getByRole('checkbox', { name: 'Display character picture in chat.', exact: true });
  const slider = section.getByRole('slider', { name: 'Chat text size', exact: true });
  const scale = initial.settings.chatTextScale === 120 ? 90 : 120;
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const writes: AppearanceStatus[] = [];
  await page.route(`**${path}`, async route => {
    if (route.request().method() === 'PUT') {
      writes.push(appearanceStatusSchema.parse(route.request().postDataJSON()));
      if (writes.length === 1) await held;
    }
    await route.continue();
  });
  try {
    await checkbox.setChecked(!initial.settings.displayCharacterPicture);
    await expect.poll(() => writes.length).toBe(1);
    await slider.focus();
    await slider.press(scale === 120 ? 'End' : 'Home');
    await expect(slider).toHaveValue(String(scale));
    await navigation.getByRole('button', { name: 'Libraries', exact: true }).click();
    await navigation.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(checkbox).toBeChecked({ checked: !initial.settings.displayCharacterPicture });
    await expect(slider).toHaveValue(String(scale));
    await checkbox.setChecked(initial.settings.displayCharacterPicture);
    await navigation.getByRole('button', { name: 'Libraries', exact: true }).click();
    release();
    await expect.poll(async () => appearanceStatusSchema.parse(await page.request.get(path).then(response => response.json())).settings)
      .toEqual({ ...initial.settings, chatTextScale: scale });
    expect(writes).toHaveLength(2);
    expect(writes[1]?.revision).toBe(initial.revision + 1);
    await page.reload();
    await navigation.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(slider).toHaveValue(String(scale));
    await expect(checkbox).toBeChecked({ checked: initial.settings.displayCharacterPicture });
  } finally {
    release();
    await page.unroute(`**${path}`);
    const current = appearanceStatusSchema.parse(await page.request.get(path).then(response => response.json()));
    const restored = await page.request.put(path, { headers: { Origin: 'http://127.0.0.1:4173' }, data: { revision: current.revision, settings: initial.settings } });
    expect(restored.ok()).toBe(true);
  }
});

for (const width of [1440, 390]) test(`app color choices save while the picker is open and invalid hex stays local at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 850 });
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  await navigateWorkspace(page, 'Libraries');
  await expect(page.getByRole('region', { name: 'Chats', exact: true }).getByRole('button', { name: 'New chat', exact: true })).toBeVisible();
  const path = '/api/application/appearance';
  const appearance = async () => appearanceStatusSchema.parse(await page.request.get(path).then(response => response.json()));
  const initial = await appearance();
  await navigateWorkspace(page, 'Settings');
  const writes: AppearanceStatus[] = [];
  page.on('request', request => {
    if (request.url().endsWith(path) && request.method() === 'PUT') writes.push(appearanceStatusSchema.parse(request.postDataJSON()));
  });
  try {
    await page.getByRole('button', { name: 'Default character speech color', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'Choose color', exact: true });
    const preview = picker.getByRole('region', { name: 'Chat text preview', exact: true });
    const personaSpeech = preview.locator('.part.user .direct-speech');
    const characterSpeech = preview.locator('.part.assistant .direct-speech');
    const personaColor = await personaSpeech.evaluate(element => getComputedStyle(element).color);
    const hex = picker.getByRole('textbox', { name: 'Hex color', exact: true });
    await expect(picker.getByRole('button', { name: 'Apply color', exact: true })).toHaveCount(0);
    await hex.fill('#zz');
    await expect(hex).toHaveAttribute('aria-invalid', 'true');
    await expect(picker.getByRole('alert')).toContainText('six-digit hex color');
    expect(writes).toHaveLength(0);
    expect((await appearance()).settings).toEqual(initial.settings);
    await picker.getByRole('button', { name: 'Coral', exact: true }).click();
    await expect(characterSpeech).toHaveCSS('color', 'rgb(240, 120, 120)');
    await expect.poll(async () => (await appearance()).settings.characterSpeechColor).toBe('#f07878');
    await hex.fill('#ab12cd');
    await expect(characterSpeech).toHaveCSS('color', 'rgb(171, 18, 205)');
    await expect(personaSpeech).toHaveCSS('color', personaColor);
    await expect.poll(async () => (await appearance()).settings.characterSpeechColor).toBe('#ab12cd');
    const hue = picker.getByRole('slider', { name: 'Hue', exact: true });
    await hue.focus();
    await hue.press('ArrowRight');
    await expect.poll(async () => (await appearance()).settings.characterSpeechColor).not.toBe('#ab12cd');
    await expect(page.getByRole('status').filter({ hasText: 'Saving changes' })).toHaveCount(0);
    const saved = await appearance();
    await expect(picker).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('instant-color-picker.png') });
    expect(await picker.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await picker.press('Escape');
    await expect(picker).toHaveCount(0);
    expect((await appearance()).settings).toEqual(saved.settings);
    if (saved.settings.characterSpeechColor === null) throw new Error('Expected a saved custom speech color');
    await expect(page.getByRole('button', { name: 'Default character speech color', exact: true })).toContainText(saved.settings.characterSpeechColor.toUpperCase());
    expect(writes).toHaveLength(3);
  } finally {
    const current = await appearance();
    const restored = await page.request.put(path, { headers: { Origin: 'http://127.0.0.1:4173' }, data: { revision: current.revision, settings: initial.settings } });
    expect(restored.ok()).toBe(true);
  }
});
