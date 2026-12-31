// Run against a production client: npm run build && node --import tsx tests/measure-frontend.ts
// Compare repeated samples on the same machine. These are diagnostics, not timing assertions.
import { chromium, expect, type Page } from '@playwright/test';
import { startBrowserApp } from './support/browser-app';
import { seedTranscript } from './support/transcript-fixture';
import { starterChatStorage } from './support/starter-chat-storage';
import { appearanceStatusSchema } from '../src/shared/appearance';
import { setupScene } from './browser/scene-fixture';
import { navigateWorkspace } from './browser/workspace-navigation';
import { openChatTool } from './browser/chat-tools';
import { selectLibraryCategory } from './browser/library-card-helpers';

async function measure(page: Page) {
  const session = await page.context().newCDPSession(page);
  await session.send('Performance.enable');
  const timings = async () => {
    const { metrics } = await session.send('Performance.getMetrics');
    const milliseconds = (name: string) => {
      const item = metrics.find(metric => metric.name === name);
      if (!item) throw new Error(`Missing Chromium timing for ${name}`);
      return item.value * 1000;
    };
    return {
      script: milliseconds('ScriptDuration'), style: milliseconds('RecalcStyleDuration'), layout: milliseconds('LayoutDuration'),
    };
  };
  type Sample = { elapsed: number; script: number; style: number; layout: number };
  const samples = new Map<string, Sample[]>();
  async function time(name: string, work: () => Promise<void>, newDocument = false) {
    // Chromium reports cumulative times for the current document.
    const before = newDocument ? { script: 0, style: 0, layout: 0 } : await timings();
    const start = performance.now();
    await work();
    const elapsed = performance.now() - start;
    const after = await timings();
    const entries = samples.get(name) ?? [];
    entries.push({
      elapsed, script: after.script - before.script, style: after.style - before.style, layout: after.layout - before.layout,
    });
    samples.set(name, entries);
  }
  const turns = page.locator('.transcript .turn');
  const input = page.getByLabel('Your next turn', { exact: true });
  const type = async (count: number) => {
    await input.focus();
    const phrase = 'I look across the water. ';
    for (let i = 0; i < 5; i++) {
      await time(`Type ${phrase.length} characters with ${count} turns`, () => page.keyboard.type(phrase));
    }
    await expect(input).toHaveValue(phrase.repeat(5));
    await input.fill('');
  };
  const story = async () => {
    await navigateWorkspace(page, 'Story');
    await expect(turns).toHaveCount(120);
  };
  await expect(turns).toHaveCount(15);
  for (let run = 0; run < 3; run++) {
    await time('Reload to latest 15 turns', async () => {
      await page.reload();
      await expect(turns).toHaveCount(15);
      await expect(input).toBeEditable();
    }, true);
    await type(15);
    for (const count of [55, 95, 120]) {
      await time('Load older turns', async () => {
        await page.locator('.transcript').evaluate(element => { element.scrollTop = 0; });
        await page.waitForFunction(n => document.querySelectorAll('.transcript .turn').length === n, count);
      });
    }
    await type(120);
    await time('Open Memory', async () => {
      await openChatTool(page, 'Inspect memory');
      await expect(page.locator('.memory-overview')).toBeVisible();
    });
    await story();
    await time('Open Request inspector', async () => {
      await openChatTool(page, 'Request inspector');
      await expect(page.locator('.inspector-overview')).toBeVisible();
    });
    await time('Open Characters', async () => {
      await navigateWorkspace(page, 'Libraries');
      await selectLibraryCategory(page, 'Characters');
      await expect(page.getByRole('article').first()).toBeVisible();
    });
    const search = page.getByRole('searchbox', { name: 'Search characters' });
    await time('Search 301 characters', async () => {
      await search.fill('Keeper 299');
      await expect(page.getByRole('article')).toHaveCount(1);
      await expect(page.getByRole('article')).toContainText('Keeper 299');
    });
    await search.fill('');
    await selectLibraryCategory(page, 'Chats');
    for (const title of ['A new story', 'The overdue ferry']) {
      await time(`Switch to ${title}`, async () => {
        await page.getByRole('button', { name: title, exact: true }).click();
        await expect(page.locator('.story-meta h1')).toHaveText(title);
        await expect(input).toBeEditable();
      });
      if (title === 'A new story') await navigateWorkspace(page, 'Libraries');
    }
    await expect(turns).toHaveCount(15);
  }

  // Keep the streaming sample independent of memory preparation on the long branch.
  await navigateWorkspace(page, 'Libraries');
  await page.getByRole('button', { name: 'Stream sample', exact: true }).click();
  await expect(page.locator('.story-meta h1')).toHaveText('Stream sample');
  const advance = async () => expect((await page.request.post('/__test/finish')).ok()).toBe(true);
  await page.request.post('/__test/mode', { data: { mode: 'scroll-stream' } });
  await input.fill('Tell me what happened.');
  await page.locator('.composer').getByRole('button', { name: 'Send', exact: true }).click();
  const reasoning = page.getByLabel('Latest model reasoning', { exact: true });
  await expect(reasoning).toContainText('Reasoning line 80');
  await advance();
  await expect(reasoning).toContainText('The newest thought');
  for (const section of ['First', 'Second', 'Third', 'Fourth']) {
    await time('Stream 30 paragraphs', async () => {
      await advance();
      await page.waitForFunction(text => document.querySelector('.transcript .turn:last-of-type')?.textContent?.includes(text), section + ' response section');
    });
  }
  await advance();
  await expect(turns.last().locator('.chat-markdown').last()).toContainText('Fourth response section');
  const median = (values: number[]) => {
    values.sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    return ((values[mid] + values[Math.floor((values.length - 1) / 2)]) / 2).toFixed(2);
  };
  console.table([...samples].map(([action, values]) => ({
    action, samples: values.length,
    medianElapsedMs: median(values.map(v => v.elapsed)), medianScriptMs: median(values.map(v => v.script)),
    medianStyleMs: median(values.map(v => v.style)), medianLayoutMs: median(values.map(v => v.layout)),
  })));
}

const app = await startBrowserApp();
try {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ baseURL: app.url, locale: 'en-US', viewport: { width: 1380, height: 900 }, storageState: starterChatStorage(app.url) });
    const { chatId, write, state } = await setupScene(page);
    const { connectionId, characterId } = (await state()).settings;
    const stream = await write('/api/chats', { title: 'Stream sample', connectionId, characterId, promptId: 'default',
      personaId: null, contextPresetId: null, targetInputTokens: 20_000 });
    const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    await write('/api/application/appearance', {
      revision: appearance.revision, settings: { ...appearance.settings, showReasoningDuringGeneration: true },
    }, 'PUT');
    for (let i = 0; i < 300; i++) {
      app.store.saveLibrary(app.store.libraryRevision(), 'characters', {
        name: `Keeper ${i}`, description: 'A ferry keeper.', personality: '', scenario: '', first_mes: '', mes_example: '',
      });
    }
    const turns = Array.from({ length: 438 }, (_, index) => ({
      user: `Visit ${index + 1}. Where is the lantern?`,
      assistant: 'Mira waits.\n\n' + 'The lantern throws **moving shadows** across the stone. '.repeat(8 + index % 15)
        + '\n\n> “We should return before morning,” she says.',
      complete: true,
    }));
    seedTranscript(app.store, 0, chatId, turns);
    seedTranscript(app.store, 0, stream.id, turns.slice(-15));
    await page.reload();
    await measure(page);
  } finally { await browser.close(); }
} finally { await app.close(); }
