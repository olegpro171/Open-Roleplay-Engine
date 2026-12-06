import { navigateWorkspace } from './workspace-navigation';
import { expect } from '@playwright/test';
import { themeSchema } from '../../src/shared/appearance';
import { defaultRegenerationInstructions } from '../../src/shared/default-prompt';
import { defaultPrompt, type LibrarySnapshot } from '../../src/shared/library';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';
import { selectLibraryCategory } from './library-card-helpers';

test('preserves the composer draft, sends guided regeneration and round-trips the three preset fields', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { calls, state, setTheme } = await setupScene(page, 'The ferry arrives.');
  const bundledFraming = { ...defaultRegenerationInstructions, ...defaultPrompt.regenerationInstructions };

  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  const draft = 'I will ask about the ferry.';
  const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
  const options = turn.getByRole('button', { name: 'Regenerate…', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Regenerate', exact: true });
  const field = dialog.getByRole('textbox', { name: 'What should this version keep or change?' });
  const include = dialog.getByRole('checkbox', { name: 'Include previous swipes' });
  const submit = dialog.getByRole('button', { name: 'Regenerate', exact: true });
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });

  async function editInstructions() {
    await navigateWorkspace(page, 'Libraries');
    await selectLibraryCategory(page, 'Prompts');
    await page.getByRole('button', { name: defaultPrompt.name, exact: true }).click();
    await page.getByRole('tab', { name: 'Action instructions', exact: true }).click();
    await page.getByRole('tabpanel', { name: 'Action instructions' }).getByText('Regenerate', { exact: true }).click();
  }
  const before = page.getByRole('textbox', { name: 'Before previous responses' });
  const after = page.getByRole('textbox', { name: 'After previous responses' });
  const guidance = page.getByRole('textbox', { name: 'With player guidance' });
  const assembly = page.getByText('How the message is assembled', { exact: true });
  const withoutReplies = page.getByText('Without previous replies', { exact: true });
  await composer.fill(draft);
  for (const theme of themeSchema.options) {
    await setTheme(theme);
    await navigateWorkspace(page, 'Story');
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await options.press('Enter');
      await expect(field).toBeInViewport({ ratio: 1 });
      await expect(include).toBeChecked();
      const fieldBounds = (await field.boundingBox())!;
      const includeBounds = (await include.boundingBox())!;
      const submitBounds = (await submit.boundingBox())!;
      const cancelBounds = (await cancel.boundingBox())!;
      expect(includeBounds.y).toBeGreaterThanOrEqual(fieldBounds.y + fieldBounds.height);
      expect(submitBounds.y).toBe(cancelBounds.y);
      expect(cancelBounds.x + cancelBounds.width).toBeCloseTo(fieldBounds.x + fieldBounds.width, 0);
      await expect(field).toHaveAttribute('placeholder', 'What should this version keep or change?');
      await expect(include).toHaveAccessibleDescription(/shows the model earlier replies for this turn/i);
      await page.keyboard.press('Tab');
      await expect(field).toBeFocused();
      await field.fill('Temporary directions');
      await expect(field).toHaveAccessibleDescription('≈ 2 tok.');
      await dialog.screenshot({ path: testInfo.outputPath(`guidance-${theme}-${width}.png`) });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(options).toBeFocused();
      await expect(composer).toHaveValue(draft);
    }
    await editInstructions();
    await expect(before).toHaveValue(bundledFraming.before);
    await expect(after).toHaveValue(bundledFraming.after);
    await expect(guidance).toHaveValue(bundledFraming.guidance);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await after.scrollIntoViewIfNeeded();
      await expect(after).toBeInViewport();
      await expect(after).toHaveAccessibleDescription(/≈ [1-9][\d,]* tok\./);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`regenerate-preset-${theme}-${width}.png`) });
      await expect(withoutReplies).toBeHidden();
      await assembly.press('Enter');
      await expect(withoutReplies).toBeVisible();
      await withoutReplies.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`regeneration-reference-${theme}-${width}.png`) });
      await assembly.press('Enter');
    }
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await navigateWorkspace(page, 'Story');
  }
  await editInstructions();
  for (const [section, instruction] of [
    ['Continue', 'Continuation instruction'],
    ['Impersonate', 'Impersonation instruction'],
    ['Opening scene', 'Opening scene instruction'],
  ]) {
    const heading = page.getByRole('tabpanel', { name: 'Action instructions' }).getByText(section, { exact: true });
    await heading.click();
    const input = page.getByRole('textbox', { name: instruction, exact: true });
    await input.scrollIntoViewIfNeeded();
    await expect(input).toHaveAccessibleDescription(/≈ [1-9][\d,]* tok\./);
    await heading.click();
  }
  await before.fill('Earlier replies:');
  await after.fill('Pick another route.');
  await guidance.fill('Keep {{guidance}}');
  await expect(before).toHaveAccessibleDescription(/≈ 3 tok\./);
  await expect(after).toHaveAccessibleDescription(/≈ 4 tok\./);
  await expect(guidance).toHaveAccessibleDescription(/≈ 5 tok\./);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(before).toHaveCount(0);
  const exported = await page.request.get('/api/library/prompts/default/export').then(response => response.json());
  const custom = { before: 'Earlier replies:', after: 'Pick another route.', guidance: 'Keep {{guidance}}' };
  expect(exported.regenerationInstructions).toEqual(custom);
  const restoredName = 'Restored regeneration preset';
  await page.locator('input[type=file][accept=".json"]').setInputFiles({
    name: 'prompt.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...exported, name: restoredName })),
  });
  await expect(page.getByRole('button', { name: restoredName, exact: true })).toBeVisible();
  const saved: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  expect(saved.prompts.find(prompt => prompt.name === restoredName)?.regenerationInstructions).toEqual(custom);
  await navigateWorkspace(page, 'Story');
  await options.click();
  await expect(field).toHaveValue('');
  await field.fill('the bell, {{char}}.');
  await page.route('**/turns/*/regenerate', route => route.fulfill({
    status: 409, json: { message: 'Synthetic revision conflict' },
  }), { times: 1 });
  await dialog.getByRole('button', { name: 'Regenerate', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Warning' })).toContainText('Synthetic revision conflict');
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(field).toHaveValue('the bell, {{char}}.');
  expect(await calls()).toEqual([]);
  await dialog.getByRole('button', { name: 'Regenerate', exact: true }).click();
  await expect(turn.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
  await expect(composer).toHaveValue(draft);
  const dispatched = await calls();
  expect(dispatched).toHaveLength(1);
  expect(dispatched[0].body.messages).toContainEqual({ role: 'user',
    content: 'Earlier replies:\n\n1. The ferry arrives.\n\nPick another route.\n\nKeep the bell, {{char}}.' });
  expect((await state()).generations[0].request?.body).toEqual(dispatched[0].body);
});

test('excludes previous swipes from the right arrow and honors the dialog preference after editing player input', async ({ page }) => {
  const { chatId, calls, state, write } = await setupScene(page);
  const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  await write('/api/library/default', { revision: library.revision, kind: 'prompts', data: {
    name: 'Current scene', blocks: [
      { id: 'history', kind: 'marker', name: 'Messages', marker: 'messages', role: 'system', enabled: true },
      { id: 'after', kind: 'text', name: 'Style', role: 'system', text: 'Write in past tense.', enabled: true },
    ],
  } }, 'PUT');
  await write(`/api/__test/transcripts/${chatId}`, { revision: (await state()).revision,
    turns: [{ user: 'I boarded the ferry.', assistant: 'The ferry sailed.', complete: true }] }, 'PUT');
  await page.reload();
  const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
  const options = turn.getByRole('button', { name: 'Regenerate…', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Regenerate', exact: true });
  const include = dialog.getByRole('checkbox', { name: 'Include previous swipes' });
  const field = dialog.getByRole('textbox');
  const submit = dialog.getByRole('button', { name: 'Regenerate', exact: true });
  const next = turn.getByRole('button', { name: 'Next response' });
  const previous = turn.getByRole('button', { name: 'Previous response' });
  const version = turn.getByRole('textbox', { name: 'Response version' });
  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  const current = 'I stayed on the dock.';
  const draft = 'A draft for my next turn.';
  await composer.fill(draft);
  await turn.getByRole('button', { name: 'Edit input' }).click();
  await page.getByLabel('Edit user text').fill(current);
  await page.getByRole('button', { name: 'Save edit' }).click();
  await expect(turn).toContainText(current);
  await expect(composer).toHaveValue(draft);
  const first = 'The ferry sailed.', reply = 'The lantern flickers. 🕯';
  const swipes = [first];
  const formatSwipes = () => [
    defaultRegenerationInstructions.before,
    ...swipes.map((text, i) => `${i + 1}. ${text}`),
    defaultRegenerationInstructions.after,
  ].join('\n\n');
  const guide = (text: string) => 'Follow the player’s guidance for this version, including any parts they want to keep: ' + text;
  async function checkAttempt(action?: string) {
    await expect(version).toHaveValue(String(swipes.length + 1));
    await expect(options).toBeEnabled();
    const requests = await calls();
    expect(requests).toHaveLength(swipes.length);
    expect(requests.at(-1)?.body.messages).toEqual([
      { role: 'user', content: current },
      ...(action ? [{ role: 'user', content: action }] : []),
      { role: 'system', content: 'Write in past tense.' },
    ]);
    swipes.push(reply);
    expect((await state()).turns[0].variants?.map(variant => variant.text)).toEqual(swipes);
    await expect(composer).toHaveValue(draft);
  }
  await expect(version).toHaveValue('1');
  await expect(next).toHaveAccessibleDescription('Regenerate response');
  await next.press('Enter');
  await checkAttempt();
  await previous.click();
  await expect(version).toHaveValue('1');
  await expect(turn).toContainText(first);
  await next.click();
  await expect(version).toHaveValue('2');
  expect(await calls()).toHaveLength(1);

  await options.click();
  await expect(include).toBeChecked();
  await include.uncheck();
  await field.fill('Discard these directions.');
  await page.keyboard.press('Escape');
  await next.click();
  await checkAttempt();
  await page.reload();
  await options.click();
  await expect(include).not.toBeChecked();
  await expect(field).toHaveValue('');
  await field.fill('Keep the bell.');
  await submit.click();
  await checkAttempt(guide('Keep the bell.'));
  await next.click();
  await checkAttempt();

  await options.click();
  await include.check();
  await field.fill('Keep the tide.');
  await submit.click();
  await checkAttempt(formatSwipes() + '\n\n' + guide('Keep the tide.'));
  await next.click();
  await checkAttempt();
  await options.click();
  await expect(include).toBeChecked();
});
