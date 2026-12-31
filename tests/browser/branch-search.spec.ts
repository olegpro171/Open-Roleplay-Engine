import { expect, type Locator, type Page } from '@playwright/test';
import type { Store } from '../../src/persistence/store';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import type { SummaryFile } from '../../src/shared/summary-file';
import { seedTranscript } from '../support/transcript-fixture';
import { test } from './isolated-app';

const query = 'lantern[7]';
const needle = 'Lantern[7]';
const reply = 'The first Lantern[7] was lost. Mira found the second Lantern[7] at dusk.';
const oldAccount = 'Old account. Lantern[7] stayed on board.';
const newAccount = 'Corrected account. Mira took Lantern[7] ashore.';

async function openStory(page: Page, store: Store) {
  store.updateChat(0, 'main', {
    title: 'The lantern ledger', characterId: null, personaId: null, contextPresetId: 'default-context', targetInputTokens: 20000,
  });
  const revision = seedTranscript(store, store.chatHeader('main').revision, 'main', Array.from({ length: 90 }, (_, i) => ({
    user: `Checkpoint ${i + 1}. ` + (i === 0 ? 'Mira carried **Lantern[7]** across the river.' : i === 88 ? 'She asked for lantern[7].' : 'The boat drifts.'),
    assistant: i === 89 ? reply : 'The river is quiet.', complete: true,
  })));
  const turns = store.readTurnSources('main');
  const summary = (start: number, end: number, text: string) => ({
    id: crypto.randomUUID(), revision: 0, level: 1, text, turns: turns.slice(start - 1, end), children: [], prior: [], manual: false,
  });
  const first = summary(1, 2, 'The keeper recorded Lantern[7] at the landing.');
  const second = summary(3, 4, 'The boat sailed home.');
  const ref = ({ id, revision }: { id: string; revision: number }) => ({ id, revision });
  const selected = { ...summary(1, 4, 'Mira returned with Lantern[7] in hand.'), level: 2, children: [ref(first), ref(second)] };
  const old = summary(5, 6, oldAccount);
  const updated = { ...old, text: newAccount, revision: 1, basedOn: ref(old), manual: true };
  const file: SummaryFile = {
    ...store.contexts.exportSummaries('main', revision).file,
    summaries: [first, second, selected, old, updated], selected: [ref(selected)],
    archivedTurnIds: selected.turns.map(turn => turn.turnId),
  };
  const { token } = store.contexts.importSummaries('main', revision, file);
  store.contexts.importSummaries('main', revision, file, token);
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Your next turn' })).toBeVisible();
}

async function openSearch(page: Page) {
  const details = page.getByRole('button', { name: /Chat details$/, expanded: false });
  if (await details.isVisible()) await details.click();
  await page.getByRole('button', { name: 'Search branch', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Search branch', exact: true });
  const field = dialog.getByRole('searchbox', { name: 'Search text' });
  await expect(field).toBeFocused();
  return { dialog, field, rows: dialog.getByRole('list', { name: 'Search results' }).getByRole('listitem') };
}

async function choose(dialog: Locator, filter: string, value: string) {
  await dialog.getByRole('combobox', { name: filter, exact: true }).click();
  await dialog.getByRole('option', { name: value, exact: true }).click();
}

function selectedText(field: Locator) {
  return field.evaluate((element: HTMLTextAreaElement) => ({
    text: element.value.slice(element.selectionStart, element.selectionEnd), start: element.selectionStart,
  }));
}

test('filters literal matches across branch memory and navigates to results beyond the first page with the map', async ({ page, browserApp }, testInfo) => {
  await openStory(page, browserApp.store);
  const { dialog, field, rows } = await openSearch(page);
  const overview = dialog.getByRole('region', { name: 'Match map' });
  const upper = overview.getByRole('group', { name: 'L2', exact: true });
  await expect(upper.getByRole('img')).toHaveCount(1);
  await field.fill('absent from this ledger');
  await expect(dialog.getByText(/No matches for/)).toBeVisible();
  await expect(upper.getByRole('img')).toHaveCount(1);
  await field.fill(query);
  const filters = dialog.locator('summary').filter({ hasText: 'Filters' });
  await expect(dialog.getByRole('combobox', { name: 'Source' })).toBeHidden();
  await filters.press('Enter');
  const history = dialog.getByRole('checkbox', { name: 'Include historical revisions' });
  await expect(history).not.toBeChecked();
  await expect(rows).toHaveCount(7);
  await expect(rows.filter({ hasText: 'Old account' })).toHaveCount(0);
  await expect(dialog.getByRole('list').getByRole('heading', { level: 3 })).toHaveText(['Turns', 'Level 1 summaries', 'Level 2 summaries']);
  const turnLane = overview.getByRole('group', { name: 'Turns', exact: true });
  const firstMark = turnLane.getByRole('button', { name: /^Turn 1 —/ });
  await firstMark.hover();
  const track = (await turnLane.boundingBox())!;
  const mark = (await firstMark.locator('span').boundingBox())!;
  const target = (await firstMark.boundingBox())!;
  expect(Math.abs(mark.width - track.width / 90)).toBeLessThan(1);
  expect(target.width).toBeGreaterThanOrEqual(44);
  expect(await firstMark.evaluate(el => el.matches(':hover'))).toBe(true);
  await page.mouse.move(target.x + target.width + 2, track.y + track.height / 2);
  expect(await firstMark.evaluate(el => el.matches(':hover'))).toBe(false);
  await dialog.getByRole('button', { name: 'Whole word', exact: true }).click();
  await history.check();
  await filters.click();
  await expect(filters).toContainText('Include historical revisions');
  await expect(rows).toHaveCount(8);
  await expect(rows.filter({ hasText: 'Checkpoint 1.' })).toContainText('Archived');
  await expect(rows.filter({ hasText: 'Checkpoint 89.' })).toContainText('Active');
  const map = dialog.getByRole('region', { name: 'Match map' });
  await expect(map.getByRole('button').first()).toBeVisible();
  const merged = rows.filter({ hasText: 'Mira returned with' });
  await merged.getByRole('button', { name: 'Show on map', exact: true }).click();
  await expect(upper.getByRole('button')).toHaveCount(1);
  await expect(merged).toHaveAttribute('aria-current', 'true');
  await expect(map.getByRole('group', { name: 'L2', exact: true }).getByRole('button').first()).toBeFocused();
  for (const theme of themeSchema.options) {
    const current = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    const saved = await page.request.put('/api/application/appearance', {
      headers: { Origin: browserApp.url }, data: { revision: current.revision, settings: { ...current.settings, theme } },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of theme === 'dark' ? [1280, 681, 680, 541, 540, 390, 320] : [1280, 390]) {
      await page.setViewportSize({ width, height: width === 1280 ? 960 : 844 });
      await expect(dialog).toBeInViewport({ ratio: 1 });
      if (width === 1280) {
        const bounds = (await dialog.boundingBox())!;
        expect(bounds.width).toBeGreaterThan(1000);
        expect(bounds.height).toBeGreaterThan(850);
      }
      await expect(field).toBeInViewport({ ratio: 1 });
      await expect(dialog.getByRole('button', { name: 'Whole word', exact: true })).toBeInViewport({ ratio: 1 });
      await expect(dialog.getByRole('button', { name: 'Regex', exact: true })).toBeInViewport({ ratio: 1 });
      await expect(map).toBeInViewport();
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`search-${theme}-${width}.png`) });
    }
  }
  for (const height of [371, 370]) {
    await page.setViewportSize({ width: 800, height });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.getByRole('button', { name: 'Match case' }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Checkpoint 89.');
  await dialog.getByRole('button', { name: 'Match case' }).click();
  await filters.click();
  await choose(dialog, 'Source', 'Summaries');
  await expect(rows).toHaveCount(4);
  for (const [status, description] of [['Active', 'Mira returned'], ['Archived', 'keeper recorded']]) {
    await choose(dialog, 'Memory status', status);
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(description);
  }
  await choose(dialog, 'Memory status', 'Retained');
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: 'Old account' }).getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(rows.filter({ hasText: 'Corrected account' }).getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();

  await choose(dialog, 'Memory status', 'All statuses');
  await choose(dialog, 'Source', 'Turns');
  await field.fill('Checkpoint');
  await expect(rows).toHaveCount(20);
  await expect(rows.first()).toContainText('Checkpoint 1.');
  const tail = map.getByRole('button').last();
  const tailRange = /Turns (\d+)–90/.exec(await tail.getAttribute('aria-label') ?? '');
  if (!tailRange) throw new Error('Expected the final marker to cover a range ending at turn 90');
  expect(Number(tailRange[1])).toBeGreaterThan(20);
  await tail.press('Enter');
  const sectionChoice = map.getByRole('group', { name: 'Choose a turn' }).getByRole('button').first();
  await expect(sectionChoice).toBeFocused();
  await expect(sectionChoice).toHaveAccessibleName(new RegExp('^Turns ' + tailRange[1] + '–'));
  await sectionChoice.press('Enter');
  const turnChoice = map.getByRole('button', { name: 'Turn ' + tailRange[1], exact: true });
  await expect(turnChoice).toBeFocused();
  await turnChoice.press('Enter');
  const current = dialog.locator('li[aria-current="true"]');
  await expect(current).toContainText(`Checkpoint ${tailRange[1]}.`);
  await current.getByRole('button', { name: 'Jump to', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.request.get('/__test/requests').then(response => response.json())).toEqual([]);
});

test('combines match options, reports invalid patterns and retains the query on reopening', async ({ page, browserApp }) => {
  await openStory(page, browserApp.store);
  const { dialog, field, rows } = await openSearch(page);
  const matchCase = dialog.getByRole('button', { name: 'Match case', exact: true });
  const wholeWord = dialog.getByRole('button', { name: 'Whole word', exact: true });
  const regex = dialog.getByRole('button', { name: 'Regex', exact: true });
  await expect(wholeWord).toHaveAttribute('aria-pressed', 'false');
  await expect(regex).toHaveAttribute('aria-pressed', 'false');
  await field.fill('Checkpoint 1');
  await expect(rows).toHaveCount(11);
  await wholeWord.press('Space');
  await expect(wholeWord).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Checkpoint 1.');

  await regex.click();
  await field.fill('[');
  await expect(dialog.getByRole('alert')).toHaveText('Enter a valid regular expression.');
  await expect(rows).toHaveCount(0);
  await expect(field).toHaveValue('[');
  await expect(field).toHaveAccessibleDescription('Enter a valid regular expression.');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByRole('region', { name: 'Match map' }).getByRole('button')).toHaveCount(0);
  const pattern = 'lantern\\[\\d+\\]';
  await field.fill(pattern);
  await expect(rows).toHaveCount(7);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await matchCase.click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Checkpoint 89.');

  await page.keyboard.press('Escape');
  await openSearch(page);
  await expect(field).toHaveValue(pattern);
  for (const option of [matchCase, wholeWord, regex]) await expect(option).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(1);

  await field.fill('(?=lantern)');
  const clear = dialog.getByRole('button', { name: 'Clear filters' });
  await expect(clear).toBeVisible();
  await clear.click();
  for (const option of [matchCase, wholeWord, regex]) await expect(option).toHaveAttribute('aria-pressed', 'false');
  await expect(field).toHaveValue('(?=lantern)');
});

test('jumps to an archived turn outside the window and edits the chosen occurrence while preserving the next-turn draft', async ({ page, browserApp }) => {
  await openStory(page, browserApp.store);
  const draft = page.getByRole('textbox', { name: 'Your next turn' });
  await draft.fill('Mira checks the tide table.');
  const archived = page.getByRole('article', { name: 'Turn 1', exact: true });
  await expect(archived).toHaveCount(0);
  const search = await openSearch(page);
  await search.field.fill(query);
  await search.rows.filter({ hasText: 'Checkpoint 1.' }).getByRole('button', { name: 'Jump to', exact: true }).click();
  await expect(search.dialog).toHaveCount(0);
  await expect(archived.locator('mark')).toHaveText(needle);
  await expect(archived.locator('mark')).toBeInViewport();
  await expect(draft).toHaveValue('Mira checks the tide table.');

  await openSearch(page);
  await expect(search.field).toHaveValue(query);
  await search.dialog.getByRole('button', { name: 'Regex', exact: true }).click();
  await search.field.fill('lantern\\[\\d+\\]');
  const replies = search.rows.filter({ hasText: 'The first' });
  await expect(replies).toHaveCount(2);
  await replies.last().getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Edit assistant text', exact: true });
  await expect(editor).toHaveValue(reply);
  await expect.poll(() => selectedText(editor)).toEqual({ text: needle, start: reply.lastIndexOf(needle) });
  await page.keyboard.insertText('Beacon[8]');
  await page.getByRole('button', { name: 'Save edit', exact: true }).click();
  const amended = 'The first Lantern[7] was lost. Mira found the second Beacon[8] at dusk.';
  await expect(page.getByRole('article', { name: 'Turn 90', exact: true })).toContainText(amended);
  expect(browserApp.store.readTurns('main', { first: 90, last: 90 })[0].assistant.text).toBe(amended);
  await expect(draft).toHaveValue('Mira checks the tide table.');
  expect(await page.request.get('/__test/requests').then(response => response.json())).toEqual([]);
});

test('opens the exact historical summary and saves a correction to the current retained revision', async ({ page, browserApp }) => {
  const { store } = browserApp;
  await openStory(page, store);
  const original = store.contexts.savedState('main');
  const search = await openSearch(page);
  await search.field.fill(query);
  await search.dialog.locator('summary').filter({ hasText: 'Filters' }).click();
  await search.dialog.getByRole('checkbox', { name: 'Include historical revisions' }).check();
  await search.rows.filter({ hasText: 'Old account' }).getByRole('button', { name: 'Jump to', exact: true }).click();
  const summary = page.getByRole('region', { name: 'Summary text', exact: true });
  await expect(summary).toHaveText(oldAccount);
  await expect(summary.locator('mark')).toHaveText(needle);
  await expect(page.getByRole('button', { name: 'Edit summary', exact: true })).toHaveCount(0);
  const back = page.getByRole('complementary', { name: 'Current chat' }).getByRole('button', { name: 'Back to search results' });
  await expect(back).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: /Chat details$/, expanded: false }).click();
  await back.click();
  await expect(search.dialog).toBeVisible();
  await expect(search.field).toHaveValue(query);
  await search.rows.filter({ hasText: 'Corrected account' }).getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Summary text', exact: true });
  await expect(editor).toHaveValue(newAccount);
  await expect.poll(() => selectedText(editor)).toEqual({ text: needle, start: newAccount.indexOf(needle) });
  await page.keyboard.insertText('Beacon[8]');
  await page.getByRole('button', { name: 'Save summary edit', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const after = store.contexts.savedState('main');
  expect(after.selected).toEqual(original.selected);
  expect(after.archivedTurnIds).toEqual(original.archivedTurnIds);
  const id = original.summaries.find(node => node.text === oldAccount)!.id;
  expect(after.summaries.filter(node => node.id === id).map(node => node.text)).toEqual([oldAccount, newAccount, 'Corrected account. Mira took Beacon[8] ashore.']);
  expect(await page.request.get('/__test/requests').then(response => response.json())).toEqual([]);
});

test('keeps the dialog stable during a delayed read and retries a failed search without losing the query', async ({ page, browserApp }) => {
  await openStory(page, browserApp.store);
  const { dialog, field, rows } = await openSearch(page);
  const path = '**/api/chats/main/search';
  for (const [width, term] of [[1280, 'The keeper recorded'], [390, 'Checkpoint 89.']] as const) {
    await page.setViewportSize({ width, height: 844 });
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route(path, async route => {
      if (route.request().postDataJSON().query === term) await pending;
      await route.continue();
    });
    const requested = page.waitForRequest(request => request.url().endsWith('/api/chats/main/search') && request.postDataJSON().query === term);
    let bounds, fieldBounds;
    try {
      await field.fill(term);
      await requested;
      await expect(dialog.getByText('Searching…', { exact: true })).toBeVisible();
      await expect(rows).toHaveCount(0);
      bounds = await dialog.boundingBox();
      fieldBounds = await field.boundingBox();
    } finally { release(); }
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(term);
    expect(await dialog.boundingBox()).toEqual(bounds);
    expect(await field.boundingBox()).toEqual(fieldBounds);
    await page.unroute(path);
  }

  await page.route(path, route => route.fulfill({ status: 503, json: { message: 'Search unavailable for this request' } }), { times: 1 });
  await field.fill(newAccount);
  await expect(dialog.getByRole('alert')).toContainText('Search unavailable for this request');
  await expect(field).toHaveValue(newAccount);
  await dialog.getByRole('button', { name: /retry/i }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(newAccount);
  await expect(dialog.getByRole('alert')).toHaveCount(0);

  let resume!: () => void;
  let delivered!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  const finished = new Promise<void>(resolve => { delivered = resolve; });
  await page.route(path, async route => {
    try {
      const response = await route.fetch();
      await wait;
      await route.fulfill({ response });
    } finally { delivered(); }
  }, { times: 1 });
  const firstSearch = page.waitForRequest(request => request.url().endsWith('/api/chats/main/search') && request.postDataJSON().query === 'Checkpoint');
  try {
    await field.fill('Checkpoint');
    await firstSearch;
    await field.fill('second Lantern[7]');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Turn 90');
  } finally { resume(); }
  await finished;
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Turn 90');
});

test('opens Russian search by keyboard and clears an empty filtered result at phone width', async ({ page, browserApp }, testInfo) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'Win32' }));
  await openStory(page, browserApp.store);
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByRole('region', { name: 'Переписка', exact: true })).toBeVisible();
  await page.keyboard.press('Alt+f');
  const dialog = page.getByRole('dialog', { name: 'Поиск по ветке' });
  const field = dialog.getByRole('searchbox', { name: 'Текст для поиска' });
  await expect(field).toBeFocused();
  const regex = dialog.getByRole('button', { name: 'Рег. выражение', exact: true });
  const wholeWord = dialog.getByRole('button', { name: 'Слово целиком', exact: true });
  await expect(wholeWord).toBeInViewport({ ratio: 1 });
  await regex.click();
  await field.fill('[');
  await expect(dialog.getByRole('alert')).toHaveText('Введите корректное регулярное выражение.');
  await regex.click();
  await field.fill(needle);
  const hits = dialog.getByRole('list', { name: 'Результаты поиска' }).getByRole('listitem');
  await expect(hits).toHaveCount(7);
  await page.setViewportSize({ width: 320, height: 568 });
  const commands = hits.first().getByRole('button');
  await expect(commands).toHaveCount(3);
  await expect.poll(() => commands.evaluateAll(items => {
    const buttons = items.map(item => item.getBoundingClientRect());
    return buttons.length === 3 && buttons.every(button => button.height >= 44 && button.top === buttons[0].top);
  })).toBe(true);
  await page.setViewportSize({ width: 667, height: 375 });
  await dialog.locator('summary').filter({ hasText: 'Фильтры' }).click();
  await dialog.getByRole('checkbox', { name: 'Включать прошлые редакции' }).check();
  await expect(hits).toHaveCount(8);
  await expect(hits.first().locator('mark')).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByText('8 совпадений', { exact: true })).toBeInViewport({ ratio: 1 });
  await page.route('**/api/chats/main/search', route => route.fulfill({
    status: 503, json: { message: 'Сервис поиска недоступен' },
  }), { times: 1 });
  await field.fill(query);
  const retry = dialog.getByRole('button', { name: 'Повторить загрузку' });
  await expect(dialog.getByRole('alert')).toBeInViewport({ ratio: 1 });
  await expect(retry).toBeInViewport({ ratio: 1 });
  await retry.click();
  await expect(hits).toHaveCount(8);
  await expect(hits.first().locator('mark')).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 390, height: 844 });
  await choose(dialog, 'Источник', 'Сводки');
  await choose(dialog, 'Статус в памяти', 'Сохранённые');
  await expect(hits).toHaveCount(2);
  await expect(dialog.getByText('2 совпадения', { exact: true })).toBeVisible();
  await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('search-ru-390.png') });
  await field.fill('Checkpoint 1.');
  const clear = dialog.getByRole('button', { name: 'Сбросить фильтры' });
  await expect(clear).toBeVisible();
  await clear.click();
  await expect(hits).toHaveCount(1);
  await expect(hits).toContainText('Checkpoint 1.');
  await expect(field).toHaveValue('Checkpoint 1.');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('keeps unsaved turn edits and the next-turn draft while jumping to an archived match', async ({ page, browserApp }) => {
  await openStory(page, browserApp.store);
  const draft = page.getByRole('textbox', { name: 'Your next turn' });
  await draft.fill('Mira checks the tide table.');
  const latest = page.getByRole('article', { name: 'Turn 90', exact: true });
  await latest.getByRole('button', { name: 'Edit response', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Edit assistant text', exact: true });
  const unsaved = 'Keep this unfinished correction while I check the early crossing.';
  await editor.fill(unsaved);
  const search = await openSearch(page);
  await search.field.fill(query);
  const archived = search.rows.filter({ hasText: 'Checkpoint 1.' });
  await expect(archived.getByRole('button', { name: 'Edit', exact: true })).toBeDisabled();
  await archived.getByRole('button', { name: 'Jump to', exact: true }).click();
  const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
  await expect(turn.locator('mark')).toBeInViewport();
  await expect(editor).toHaveValue(unsaved);
  await page.getByRole('button', { name: 'Cancel edit', exact: true }).click();
  await expect(draft).toHaveValue('Mira checks the tide table.');
  expect(browserApp.store.readTurns('main', { first: 90, last: 90 })[0].assistant.text).toBe(reply);
});

test('can dismiss a slow jump and ignores its late transcript response', async ({ page, browserApp }) => {
  await openStory(page, browserApp.store);
  const target = browserApp.store.readTurns('main', { first: 1, last: 1 })[0];
  const jumpRequest = (url: URL) => url.pathname === '/api/chats/main/story' && url.searchParams.get('anchor') === target.id;
  const draft = page.getByRole('textbox', { name: 'Your next turn' });
  await draft.fill('Mira checks the tide table.');
  for (const dismiss of ['close button', 'Escape'] as const) {
    const { dialog, field, rows } = await openSearch(page);
    await field.fill(query);
    const jump = rows.filter({ hasText: 'Checkpoint 1.' }).getByRole('button', { name: 'Jump to', exact: true });
    let deliver!: () => void;
    const delayed = new Promise<void>(resolve => { deliver = resolve; });
    const requested = page.waitForRequest(request => jumpRequest(new URL(request.url())));
    await page.route(jumpRequest, async route => {
      const response = await route.fetch();
      await delayed;
      await route.fulfill({ response });
    }, { times: 1 });
    try {
      await jump.click();
      await requested;
      if (dismiss === 'Escape') await page.keyboard.press('Escape');
      else {
        const close = dialog.getByRole('button', { name: 'Close', exact: true });
        await expect(close).toBeEnabled();
        await close.click();
      }
      await expect(dialog).toHaveCount(0);
    } finally { deliver(); }
    await page.unrouteAll({ behavior: 'wait' });
    const request = await requested;
    expect(await request.response()).toBeNull();
    await expect(page.getByRole('article', { name: 'Turn 1', exact: true })).toHaveCount(0);
    await expect(page.getByRole('article', { name: 'Turn 90', exact: true })).toBeInViewport();
    await expect(draft).toHaveValue('Mira checks the tide table.');
  }
});

test('selects adjacent and separated hits in the same small area on a long branch', async ({ page, browserApp }) => {
  const store = browserApp.store;
  seedTranscript(store, store.chatHeader('main').revision, 'main', Array.from({ length: 320 }, (_, index) => ({
    user: 'At the quay ' + (index + 1), assistant: index === 2 ? 'Beacon. '.repeat(22)
      : [3, 5, 7, 311].includes(index) ? 'Beacon ' + (index + 1) : 'Fog.', complete: true,
  })));
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Your next turn' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 640 });
  const { dialog, field } = await openSearch(page);
  await field.fill('Beacon');
  const map = dialog.getByRole('region', { name: 'Match map' });
  const first = map.getByRole('group', { name: 'Turns', exact: true }).getByRole('button').first();
  await expect(first).toBeVisible();
  expect((await first.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  for (const turn of [6, 3, 4, 8]) {
    await first.click();
    const choice = map.getByRole('button', { name: 'Turn ' + turn, exact: true });
    await expect(choice).toBeInViewport({ ratio: 1 });
    await choice.click();
    const hit = dialog.locator('li[aria-current="true"]');
    await expect(hit).toBeFocused();
    await expect(hit.getByRole('heading').last()).toContainText('Turn ' + turn);
    await hit.getByRole('button', { name: 'Show on map' }).click();
    await expect(first).toBeFocused();
  }
  await first.press('Enter');
  await page.keyboard.press('ArrowRight');
  await expect(map.getByRole('button', { name: 'Turn 4', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(first).toBeFocused();
  await map.getByRole('group', { name: 'Turns', exact: true }).getByRole('button').last().click();
  await expect(dialog.locator('li[aria-current="true"]')).toContainText('Beacon 312');
  await expect(field).toHaveValue('Beacon');

  // A catch-all query needs more than one level of ranges on a small screen.
  await field.fill('quay');
  await expect(first).toHaveAccessibleName(/Turns 1–.* matches/);
  await expect(dialog.getByRole('status').filter({ hasText: '320 matches' })).toBeVisible();
  await first.click();
  const choices = map.getByRole('group', { name: 'Choose a turn' });
  const secondRange = choices.getByRole('button', { name: /^Turns / }).nth(1);
  const label = await secondRange.innerText();
  await secondRange.click();
  const back = choices.getByRole('button', { name: 'Back to ranges' });
  await expect(back).toBeInViewport({ ratio: 1 });
  await back.click();
  await expect(secondRange).toBeFocused();
  await expect(secondRange).toHaveText(label);
  await secondRange.press('Enter');
  await page.keyboard.press('Escape');
  await expect(secondRange).toBeFocused();
  await choices.getByRole('button', { name: /^Turns 1–/ }).click();
  // A narrower map groups more matches per bin and can add another level.
  const ranges = choices.getByRole('button', { name: /^Turns / });
  for (const label of await ranges.allInnerTexts()) {
    const [start, end] = label.split('–').map(Number);
    if (start <= 4 && end >= 4) {
      await choices.getByRole('button', { name: 'Turns ' + label, exact: true }).click();
      break;
    }
  }
  await choices.getByRole('button', { name: 'Turn 4', exact: true }).click();
  await expect(dialog.locator('li[aria-current="true"]')).toContainText('At the quay 4');
  expect(await page.request.get('/__test/requests').then(response => response.json())).toEqual([]);
});

test('scrolls past expanded filters to the first match in short windows', async ({ page, browserApp }) => {
  await openStory(page, browserApp.store);
  const { dialog, field, rows } = await openSearch(page);
  await field.fill(needle);
  await dialog.locator('summary').filter({ hasText: 'Filters' }).click();
  for (const [width, height] of [[320, 568], [390, 490], [599, 360], [600, 360]]) {
    await page.setViewportSize({ width, height });
    const checkbox = dialog.getByRole('checkbox');
    await checkbox.scrollIntoViewIfNeeded();
    await expect(checkbox).toBeInViewport();
    const mark = rows.first().locator('mark');
    await mark.scrollIntoViewIfNeeded();
    await expect(mark).toBeInViewport({ ratio: 1 });
    if (width < 600) await expect(field).not.toBeInViewport();
    await rows.first().getByRole('button', { name: 'Edit', exact: true }).scrollIntoViewIfNeeded();
    await expect(rows.first().getByRole('button', { name: 'Edit', exact: true })).toBeInViewport({ ratio: 1 });
  }
});
