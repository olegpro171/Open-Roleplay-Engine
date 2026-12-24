import { expect, type Locator, type Page } from '@playwright/test';
import type { LibrarySnapshot } from '../../src/shared/library';
import { defaultChatInputTarget } from '../../src/shared/chat-defaults';

export async function openChatCreation(page: Page, language: 'en' | 'ru' = 'en') {
  const label = language === 'ru' ? 'Новый чат' : 'New chat';
  const chats = page.getByRole('region', { name: language === 'ru' ? 'Чаты' : 'Chats', exact: true });
  await chats.getByRole('button', { name: label, exact: true }).click();
  await expect(page.getByRole('main', { name: label, exact: true })).toBeVisible();
}

export function participantRow(dialog: Locator, name: string) {
  return dialog.getByRole('region').getByRole('button', { name, exact: true });
}

export async function chooseParticipant(page: Page, label: 'Character' | 'Persona', name: string | null) {
  await page.getByRole('button', { name: label, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Select ${label.toLowerCase()}`, exact: true });
  if (name === null) {
    const required = label === 'Character' && await page.getByRole('main', { name: 'New chat' }).isVisible();
    await dialog.getByRole('button', { name: required ? 'Clear selection' : `No ${label.toLowerCase()}`, exact: true }).click();
  }
  else await participantRow(dialog, name).click();
}

export async function chooseNewChatCharacter(page: Page, name: string, language: 'en' | 'ru' = 'en') {
  const label = language === 'ru' ? 'Персонаж' : 'Character';
  const panel = page.getByRole('region', { name: label, exact: true });
  const selector = panel.getByRole('button', { name: label, exact: true });
  const selected = panel.getByRole('heading', { name, exact: true });
  await expect(selector.or(selected).first()).toBeVisible();
  if (await selector.isVisible()) {
    await selector.click();
    const dialog = page.getByRole('dialog', { name: language === 'ru' ? 'Выбор персонажа' : 'Select character', exact: true });
    await participantRow(dialog, name).click();
  }
  await expect(selected).toBeVisible();
}

export async function addChatModel(page: Page) {
  const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  const response = await page.request.post('/api/library', {
    headers: { Origin: new URL(page.url()).origin },
    data: { kind: 'connections', revision: library.revision, data: {
      name: 'Chat fixture model', endpoint, model: 'mock', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {},
    } },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

export async function addChatCharacter(page: Page, name: string) {
  const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  const response = await page.request.post('/api/library', {
    headers: { Origin: new URL(page.url()).origin },
    data: { kind: 'characters', revision: library.revision, data: {
      name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '',
    } },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

// Tool and editor tests also cover existing chats without a Character.
export async function openBlankChatFixture(page: Page) {
  const response = await page.request.post('/api/chats', {
    headers: { Origin: new URL(page.url()).origin },
    data: { title: 'A new story', targetInputTokens: defaultChatInputTarget, memoryMode: 'target', characterId: null, personaId: null },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { id } = await response.json();
  await page.evaluate(id => localStorage.setItem('roleplay-chat', id), id);
  await page.reload();
  await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toBeVisible();
}

export async function openSidebarPromptPeek(page: Page) {
  const details = page.getByRole('button', { name: /Chat details$/, expanded: false });
  if (await details.isVisible()) await details.click();
  const context = page.locator('.context-dropdown');
  if (await context.getAttribute('open') === null) await context.locator('summary').click();
  await context.getByRole('button', { name: 'Prompt peek', exact: true }).click();
}

export async function openMemorySection(page: Page, name: 'Source turns and dependencies' | 'Technical details') {
  const summary = page.locator('.memory-panel details > summary').filter({ hasText: new RegExp('^' + name + '$') });
  if (await summary.locator('..').getAttribute('open') === null) await summary.click();
}

export async function openChatTool(page: Page, name: 'Chat settings' | 'Inspect memory' | 'Request inspector' | 'Chat branches' | 'Pinned turns') {
  await clickChatTool(page, name, 'Chat details');
}

// Exercise the manual-copy path so these checks work without host clipboard access.
export async function revealRequestJson(page: Page) {
  const restore = await page.evaluateHandle(() => {
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const execCommand = document.execCommand;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.execCommand = () => false;
    return () => {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
      document.execCommand = execCommand;
    };
  });
  try {
    const panel = page.getByRole('tabpanel', { name: 'Request', exact: true });
    await panel.getByRole('button', { name: 'Copy request JSON', exact: true }).click();
    const field = panel.getByRole('textbox', { name: 'Copy the selected JSON manually.' });
    await expect(field).toBeVisible();
    return field;
  } finally {
    await restore.evaluate(reset => reset());
    await restore.dispose();
  }
}

async function clickChatTool(page: Page, name: string, detailsName: string) {
  const tool = page.locator('.story-meta').getByRole('button', { name, exact: true });
  const collapsedDetails = page.getByRole('button', { name: new RegExp(detailsName + '$'), expanded: false });
  // Story may still be loading after a reload or branch switch.
  await expect(collapsedDetails.or(tool).first()).toBeVisible();
  if (await collapsedDetails.isVisible()) await collapsedDetails.click();
  await tool.click();
}

export async function openNewChatSettings(page: Page, language: 'en' | 'ru' = 'en') {
  const name = language === 'ru' ? 'Настройки чата' : 'Chat settings';
  const settings = page.getByRole('region', { name, exact: true });
  const conversation = page.getByRole('region', { name: language === 'ru' ? 'Переписка' : 'Conversation', exact: true });
  await expect(settings.or(conversation)).toBeVisible();
  if (await settings.isVisible()) return;
  await clickChatTool(page, name, language === 'ru' ? 'О чате' : 'Chat details');
  await expect(settings).toBeVisible();
}
