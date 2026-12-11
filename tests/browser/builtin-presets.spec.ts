import { expect, type Page } from '@playwright/test';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { defaultPrompt, type LibrarySnapshot } from '../../src/shared/library';
import { englishPrompt } from '../../src/shared/default-prompt-en';
import { englishContextPreset } from '../../src/shared/default-context-preset';
import { test } from './isolated-app';
import { openChatTool } from './chat-tools';
import { openLibraryActions, selectLibraryCategory } from './library-card-helpers';
import { navigateWorkspace } from './workspace-navigation';

async function setup(page: Page, origin: string) {
  const response = await page.request.post('/api/setup', { headers: { Origin: origin }, data: { password: 'browser-synthetic-password' } });
  expect(response.ok(), await response.text()).toBe(true);
}
function card(page: Page, name: string) {
  return page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
}
async function library(page: Page): Promise<LibrarySnapshot> {
  const response = await page.request.get('/api/library');
  expect(response.ok()).toBe(true);
  return response.json();
}

test('discovers a newer bundled catalog when an open tab resumes with the same library revision', async ({ browserApp, page }) => {
  const { store, url } = browserApp;
  store.sqlite.prepare("UPDATE builtin_presets SET installed_version = 0 WHERE id = 'default'").run();
  await setup(page, url);
  const current = await library(page);
  // The installed rows stay the same while the server is replaced. Its previous
  // build had no update to offer, so this is the snapshot cached by the open tab.
  await page.route('**/api/library?*', route => route.fulfill({ json: {
    ...current, builtinPresetCatalog: '0'.repeat(64),
    builtinPresets: { ...current.builtinPresets, default: { modified: false, updateAvailable: false } },
  } }));
  await page.goto('/');
  const tab = page.getByRole('button', { name: 'Libraries', exact: true });
  await expect(tab).toBeVisible();
  await expect(tab).not.toHaveAttribute('aria-description', 'Update available');
  await page.unroute('**/api/library?*');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(tab).toHaveAccessibleDescription('Update available');
  expect((await library(page)).revision).toBe(current.revision);
});

test('traces the library indicator to the memory preset when a user copy has the same name', async ({ browserApp, page }) => {
  const { store, url } = browserApp;
  store.sqlite.prepare("UPDATE builtin_presets SET installed_version = 0 WHERE id = 'default-context-en'").run();
  store.saveLibrary(store.libraryRevision(), 'contexts', englishContextPreset);
  await setup(page, url);
  await page.goto('/');
  await navigateWorkspace(page, 'Libraries');
  const categories = page.getByRole('navigation', { name: 'Library categories' });
  await expect(categories.getByRole('button', { name: 'Memory presets' })).toHaveAccessibleDescription('Update available');
  await expect(categories.getByRole('button', { name: 'Prompts' })).toHaveAccessibleDescription('');

  await page.setViewportSize({ width: 390, height: 844 });
  const picker = page.getByRole('combobox', { name: 'Library categories' });
  await picker.click();
  const memory = page.getByRole('option', { name: 'Memory presets', exact: true });
  await expect(memory.getByText('Update available')).toBeVisible();
  await memory.click();
  await expect(picker).toHaveAccessibleDescription('Update available');
  const matches = card(page, englishContextPreset.name);
  await expect(matches).toHaveCount(2);
  const update = page.getByRole('button', { name: 'Update', exact: true });
  const marked = matches.filter({ has: update });
  const copy = matches.filter({ hasNot: update });
  const markedTitle = marked.getByRole('heading').getByRole('button');
  const copyTitle = copy.getByRole('heading').getByRole('button');
  await expect(markedTitle).toHaveAccessibleDescription('Update available');
  await expect(copyTitle).toHaveAccessibleDescription('');
  for (const width of [320, 390, 800, 801, 1440]) {
    await page.setViewportSize({ width, height: width === 800 ? 390 : 844 });
    const name = await markedTitle.boundingBox();
    const copyName = await copyTitle.boundingBox();
    const button = await update.boundingBox();
    const markedCard = await marked.boundingBox();
    const copyCard = await copy.boundingBox();
    if (!name || !copyName || !button || !markedCard || !copyCard) throw new Error('Missing preset card or update control');
    expect(name.x + name.width).toBeLessThanOrEqual(button.x + 1);
    expect(Math.abs(name.y + name.height / 2 - button.y - button.height / 2)).toBeLessThanOrEqual(1);
    const titleInset = name.y - markedCard.y;
    const copyTitleInset = copyName.y - copyCard.y;
    expect(Math.abs(titleInset - copyTitleInset)).toBeLessThanOrEqual(3);
    expect(button.height).toBeGreaterThanOrEqual(44);
    await expect(update).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await update.click();
  await expect(update).toHaveCount(0);
  await expect(matches.getByRole('heading').getByRole('button').first()).toHaveAccessibleDescription('');
  await expect(matches.getByRole('heading').getByRole('button').last()).toHaveAccessibleDescription('');
  await expect(picker).toHaveAccessibleDescription('');
  await picker.click();
  await expect(memory).toHaveAccessibleDescription('');
});

test('updates only the selected preset after review, preserves a manual copy and rejects a stale confirmation', async ({ browserApp, page }) => {
  const { store, url } = browserApp;
  // Simulate an earlier installed version while retaining its shipped-content baseline.
  store.sqlite.prepare("UPDATE builtin_presets SET installed_version = 0 WHERE id IN ('default', 'default-en')").run();
  await setup(page, url);
  await page.goto('/');
  const libraryTab = page.getByRole('button', { name: 'Libraries', exact: true });
  await expect(libraryTab).toHaveAccessibleDescription('Update available');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Prompts');
  await card(page, defaultPrompt.name).getByRole('heading').getByRole('button').click();
  const customName = 'My instructions';
  await page.getByLabel('Name', { exact: true }).fill(customName);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const custom = card(page, customName);
  const update = (name: string) => card(page, name).getByRole('button', { name: 'Update', exact: true });
  await update(customName).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('choose Duplicate');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(update(customName)).toBeFocused();
  await (await openLibraryActions(page, custom)).getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
  const copy = card(page, customName + ' copy');
  await expect(copy).toBeVisible();
  await expect(copy.getByText('Update available')).toHaveCount(0);

  await update(customName).click();
  const currentName = 'Changed in another window';
  const edit = await page.request.put('/api/library/default', { headers: { Origin: url }, data: {
    kind: 'prompts', revision: (await library(page)).revision, data: { ...defaultPrompt, name: currentName },
  } });
  expect(edit.ok(), await edit.text()).toBe(true);
  await dialog.getByRole('button', { name: 'Update', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
  expect((await library(page)).prompts.find(preset => preset.id === 'default')?.name).toBe(currentName);
  await update(currentName).click();
  await dialog.getByRole('button', { name: 'Update', exact: true }).click();
  await expect(card(page, defaultPrompt.name)).toBeVisible();
  await expect(update(defaultPrompt.name)).toHaveCount(0);
  await expect(copy).toBeVisible();
  await expect(update(englishPrompt.name)).toBeVisible();
  await expect(libraryTab).toHaveAccessibleDescription('Update available');

  await update(englishPrompt.name).click();
  await expect(update(englishPrompt.name)).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(libraryTab).not.toHaveAttribute('aria-description', 'Update available');
  expect(await page.request.get('/__test/requests').then(response => response.json())).toEqual([]);
});

test('reviews linked branches, transfers a bookmarked preset and restores on request', async ({ browserApp, page }) => {
  const { store, url } = browserApp;
  store.sqlite.prepare("UPDATE builtin_presets SET installed_version = 0 WHERE id = 'default-context-en'").run();
  await setup(page, url);
  await page.goto('/');
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Prompts');
  const dialog = page.getByRole('dialog');
  const remove = async (name: string) => {
    await (await openLibraryActions(page, card(page, name))).getByRole('menuitem', { name: 'Delete', exact: true }).click();
    await expect(dialog).toBeVisible();
  };
  await remove(defaultPrompt.name);
  await expect(dialog.getByText('A new story', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Main', { exact: true })).toBeVisible();
  const confirm = dialog.getByRole('button', { name: 'Replace and delete', exact: true });
  const replacement = dialog.getByRole('combobox', { name: 'Replacement' });
  await expect(confirm).toBeDisabled();
  await replacement.click();
  await dialog.getByRole('option', { name: englishPrompt.name, exact: true }).click();
  await expect(confirm).toBeEnabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await selectLibraryCategory(page, 'Memory presets');
  await page.getByRole('button', { name: 'New memory preset', exact: true }).click();
  await page.getByRole('tab', { name: 'Prompts', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'First-layer extraction prompt' })).toHaveValue(/complete summary in English/);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  const memory = card(page, englishContextPreset.name);
  const bookmark = memory.getByRole('button', { name: `Set ${englishContextPreset.name} as default`, exact: true });
  await bookmark.click();
  const clear = memory.getByRole('button', { name: `Clear ${englishContextPreset.name} as default`, exact: true });
  await expect(clear).toHaveAttribute('aria-pressed', 'true');
  await remove(englishContextPreset.name);
  await expect(dialog.getByText('The replacement will also become the default for new chats.')).toBeVisible();
  await expect(confirm).toBeDisabled();
  await replacement.click();
  await dialog.getByRole('option', { name: 'Эпистемика 1.5-RU', exact: true }).click();
  await confirm.click();
  await expect(memory).toHaveCount(0);
  await page.reload();
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Memory presets');
  await expect(memory).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Libraries', exact: true })).not.toHaveAttribute('aria-description', 'Update available');

  await navigateWorkspace(page, 'Settings');
  const restore = page.getByRole('button', { name: 'Restore standard presets', exact: true });
  await restore.click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect((await library(page)).contexts.find(item => item.id === 'default-context-en')).toBeUndefined();
  await restore.click();
  const restoredPresets = page.waitForResponse(response => response.url().endsWith('/api/library/builtin/restore') && response.ok());
  await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
  await restoredPresets;
  await navigateWorkspace(page, 'Libraries');
  await expect(memory).toBeVisible();
  await expect(memory.getByText('Update available')).toHaveCount(0);
  expect(await page.request.get('/__test/requests').then(response => response.json())).toEqual([]);
});

test('keeps Russian update, confirmation and restore controls usable in every theme on desktop and phone', async ({ browserApp, page }, testInfo) => {
  test.setTimeout(75_000);
  const { store, url } = browserApp;
  store.sqlite.prepare("UPDATE builtin_presets SET installed_version = 0 WHERE id = 'default'").run();
  const name = 'Игровой промпт с правками для длинной истории и нескольких персонажей';
  store.saveLibrary(store.libraryRevision(), 'prompts', { ...defaultPrompt, name }, 'default');
  await setup(page, url);
  await page.addInitScript(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.goto('/');
  await navigateWorkspace(page, 'Библиотека');
  await selectLibraryCategory(page, 'Промпты', 'Разделы библиотеки');
  const updateCard = card(page, name);
  const update = updateCard.getByRole('button', { name: 'Обновить', exact: true });
  const dialog = page.getByRole('dialog');
  for (const theme of themeSchema.options) {
    const state = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    const response = await page.request.put('/api/application/appearance', { headers: { Origin: url }, data: { revision: state.revision, settings: { ...state.settings, theme } } });
    expect(response.ok(), await response.text()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      if (width === 390) {
        const nav = page.getByRole('navigation', { name: 'Рабочая область', exact: true });
        await nav.getByRole('button', { name: 'Рабочая область', exact: true }).click();
        await expect(nav.getByRole('menuitem', { name: 'Библиотека', exact: true })).toHaveAccessibleDescription('Доступно обновление');
        await page.keyboard.press('Escape');
        await page.getByRole('combobox', { name: 'Разделы библиотеки' }).click();
        const markedOption = page.getByRole('option', { name: 'Промпты', exact: true });
        await expect(markedOption.getByText('Доступно обновление')).toBeInViewport();
        await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`categories-${theme}-${width}.png`) });
        await page.keyboard.press('Escape');
      } else {
        const category = page.getByRole('navigation', { name: 'Разделы библиотеки' }).getByRole('button', { name: 'Промпты', exact: true });
        await expect(category).toHaveAccessibleDescription('Доступно обновление');
      }
      await expect(updateCard.getByText('Доступно обновление', { exact: true })).toHaveCount(0);
      const title = updateCard.getByRole('heading').getByRole('button');
      await expect(title).toHaveAccessibleName(name);
      const label = title.getByText(name, { exact: true });
      if (width === 390) {
        expect(await label.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).maskImage !== 'none')).toBe(true);
      }
      await update.focus();
      await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`catalog-${theme}-${width}.png`) });
      await update.press('Enter');
      await expect(dialog).toContainText('Дублировать');
      await expect(dialog.getByRole('button', { name: 'Отмена' })).toBeInViewport({ ratio: 1 });
      await dialog.screenshot({ animations: 'disabled', path: testInfo.outputPath(`update-${theme}-${width}.png`) });
      await page.keyboard.press('Escape');
      await expect(update).toBeFocused();
      await navigateWorkspace(page, 'Настройки');
      const categories = page.getByRole('navigation', { name: 'Разделы настроек' });
      await expect(categories.getByRole('button')).toHaveText(['Интерфейс', 'Чаты и пресеты', 'Доступ', 'Данные']);
      await categories.getByRole('button', { name: 'Чаты и пресеты' }).click();
      const group = page.getByRole('region', { name: 'Чаты и пресеты', exact: true });
      const restore = group.getByRole('button', { name: 'Восстановить стандартные пресеты', exact: true });
      await expect(restore).toHaveAccessibleDescription('Вернёт удалённые стандартные пресеты и сбросит правки в них. Ваши копии не изменятся.');
      const defaults = group.getByRole('region', { name: 'Новые чаты', exact: true });
      await expect(defaults).toBeVisible();
      await expect(defaults.getByRole('button', { name: 'Восстановить стандартные пресеты' })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'О программе', exact: true })).toBeVisible();
      await restore.scrollIntoViewIfNeeded();
      await expect(restore).toBeInViewport({ ratio: 1 });
      await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`restore-row-${theme}-${width}.png`) });
      await restore.click();
      await expect(dialog).toContainText('Удалённые стандартные пресеты появятся снова');
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await dialog.screenshot({ animations: 'disabled', path: testInfo.outputPath(`restore-${theme}-${width}.png`) });
      await dialog.getByRole('button', { name: 'Отмена' }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await navigateWorkspace(page, 'Библиотека');
    }
  }
});

test('saves Chat settings and Inspect memory for inline instructions after the Russian preset is deleted', async ({ browserApp, page }) => {
  const { store, url } = browserApp;
  const connection = { name: 'Story', endpoint: 'http://localhost/v1', model: 'synthetic', contextWindow: 64_000,
    maxOutputTokens: 1_000, customParameters: {} };
  const inline = { title: 'The tower', instructions: 'Narrate as a chronicler.', character: 'A tower keeper.',
    persona: 'A visitor.', targetInputTokens: 8_000 };
  store.saveSettings(store.chatHeader().revision, connection, inline);
  store.deleteLibrary(store.libraryRevision(), 'prompts', 'default');
  await setup(page, url);
  await page.addInitScript(() => localStorage.setItem('roleplay-chat', 'main'));
  await page.goto('/');
  await openChatTool(page, 'Chat settings');
  await expect(page.getByRole('combobox', { name: 'Prompt preset', exact: true })).toHaveText('Instructions saved in this chat');
  await page.getByLabel('Chat title', { exact: true }).fill('Renamed tower');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await openChatTool(page, 'Inspect memory');
  await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
  const settings = page.getByRole('group', { name: 'Preparation settings', exact: true });
  await settings.getByRole('textbox', { name: 'Input target', exact: true }).fill('4000');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => store.chatHeader().settings.targetInputTokens).toBe(4_000);
  expect(store.chatHeader().settings).toMatchObject({ ...inline, title: 'Renamed tower', targetInputTokens: 4_000 });
  expect(store.chatHeader().settings.promptId).toBeUndefined();
  expect(await page.request.get('/__test/requests').then(response => response.json())).toEqual([]);
});

test('creates custom presets with English defaults in the Russian interface', async ({ browserApp, page }) => {
  await setup(page, browserApp.url);
  await page.addInitScript(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.goto('/');
  await navigateWorkspace(page, 'Библиотека');
  await selectLibraryCategory(page, 'Пресеты памяти', 'Разделы библиотеки');
  await page.getByRole('button', { name: 'Новый пресет памяти', exact: true }).click();
  const templateName = 'Custom Epistemics test';
  await page.getByRole('textbox', { name: 'Имя', exact: true }).fill(templateName);
  const tokenMode = page.getByRole('checkbox', { name: 'Измерять дословную историю в токенах', exact: true });
  const tokenFloor = page.getByRole('textbox', { name: 'Минимум дословных токенов', exact: true });
  await expect(tokenMode).toBeChecked();
  await expect(tokenFloor).toHaveValue('2000');
  await tokenMode.uncheck();
  await expect(page.getByRole('textbox', { name: 'Минимум дословных ходов', exact: true })).toHaveValue('5');
  await tokenMode.check();
  await expect(tokenFloor).toHaveValue('2000');
  await expect(page.getByRole('textbox', { name: 'Сохранять сводок на уровне', exact: true })).toHaveValue('3');
  await page.getByRole('tab', { name: 'Промпты', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Промпт сводки первого уровня', exact: true }))
    .toHaveValue(englishContextPreset.extractionPrompt);
  await page.getByText('Объединение сводок', { exact: true }).filter({ visible: true }).click();
  await expect(page.getByRole('textbox', { name: 'Промпт сжатия верхних уровней', exact: true }))
    .toHaveValue(englishContextPreset.promotionPrompt);
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  const stock = await library(page);
  expect(stock.contexts.find(preset => preset.name === templateName)).toMatchObject({
    name: templateName, connectionId: null, minTail: 5, minTailTokens: 2_000, batchSize: 3,
    summaryTokens: 750, summaryPercent: { extraction: 30, promotion: 50 }, promotionGroup: 3,
    retainedPerLevel: 3, extractionPrompt: englishContextPreset.extractionPrompt,
    promotionPrompt: englishContextPreset.promotionPrompt, repairPrompt: englishContextPreset.repairPrompt,
  });
  expect(stock.contexts.find(preset => preset.id === 'default-context-en')).toMatchObject(englishContextPreset);

  await selectLibraryCategory(page, 'Промпты', 'Разделы библиотеки');
  await page.getByRole('button', { name: 'Новый промпт', exact: true }).click();
  await page.getByRole('tab', { name: 'Инструкции', exact: true }).click();
  await page.getByText('Продолжить', { exact: true }).filter({ visible: true }).click();
  await expect(page.getByRole('textbox', { name: 'Инструкция для продолжения', exact: true }))
    .toHaveValue(/^\[OOC: Continue the scene/);
});
