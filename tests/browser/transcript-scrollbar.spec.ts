import { expect } from '@playwright/test';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';

test('keeps the reading passage visible when hiding the sidebar reflows a narrow desktop chat', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 760 });
  const paragraphs = Array.from({ length: 32 }, (_, i) =>
    `Stop ${i + 1}. ` + 'The keeper walks along the pier, checking each mooring line before the night ferry arrives. '.repeat(3).trim());
  await setupScene(page, paragraphs.join('\n\n'));
  const passage = page.getByText(paragraphs[15], { exact: true });
  await passage.evaluate(node => node.scrollIntoView({ block: 'center' }));
  await expect(page.getByRole('button', { name: 'Latest turn' })).toBeVisible();
  const initial = (await passage.boundingBox())!;
  await page.getByRole('button', { name: 'Hide chat sidebar' }).click();
  await expect(passage).toBeInViewport({ ratio: 1 });
  expect((await passage.boundingBox())!.height).toBeLessThan(initial.height);
  await page.getByRole('button', { name: 'Show chat sidebar' }).click();
  await expect(passage).toBeInViewport({ ratio: 1 });
  expect((await passage.boundingBox())!.height).toEqual(initial.height);
});

for (const width of [1440, 390]) {
  test(`Story scrolls to the window edge as the composer changes height at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    const draft = page.getByRole('textbox', { name: 'Your next turn' });
    const scene = await setupScene(page);
    await scene.write(`/api/__test/transcripts/${scene.chatId}`, {
      revision: (await scene.state()).revision,
      turns: Array.from({ length: 5 }, (_, index) => ({
        user: `I ask about the brass key at stop ${index + 1}.`,
        assistant: 'The keeper waits by the lantern.\n\n'.repeat(24),
        complete: true,
      })),
    }, 'PUT');
    await page.reload();

    const transcript = page.locator('.transcript');
    const composer = page.locator('form.composer');
    const lastActions = page.getByRole('article', { name: 'Turn 5', exact: true })
      .getByRole('button', { name: 'More turn actions', exact: true });
    await expect(lastActions).toBeAttached();
    const edgeGaps = () => transcript.evaluate(node => {
      const rect = node.getBoundingClientRect();
      return [innerWidth - rect.right, innerHeight - rect.bottom].map(Math.round);
    });
    const scrollTop = () => transcript.evaluate(node => node.scrollTop);
    const distanceFromEnd = () => transcript.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop);
    const expectLastActionsClear = async () => {
      await expect.poll(edgeGaps).toEqual([0, 0]);
      await expect.poll(distanceFromEnd).toBeLessThanOrEqual(1);
      const fieldTop = await composer.evaluate(node => node.getBoundingClientRect().top);
      expect(await lastActions.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThan(fieldTop);
      await lastActions.click({ trial: true, scroll: 'none' });
    };
    await expectLastActionsClear();

    const initialFieldHeight = await draft.evaluate(node => node.clientHeight);
    await draft.fill('I wait beside the lantern.\n'.repeat(10));
    expect(await draft.evaluate(node => node.clientHeight)).toBeGreaterThan(initialFieldHeight + 100);
    await expectLastActionsClear();

    // Replacing a selection can briefly empty a native auto-sizing field, even
    // when the replacement takes up the same number of lines.
    await draft.fill('I listen at the pier.\n'.repeat(10));
    await expectLastActionsClear();

    const end = await scrollTop();
    await transcript.hover();
    await page.mouse.wheel(0, -16);
    await expect.poll(scrollTop).toBeCloseTo(end - 16, 0);
    await draft.fill('I step onto the ferry.\n'.repeat(10));
    expect(await scrollTop()).toBeCloseTo(end - 16, 0);
    await page.mouse.wheel(0, -400);
    await expect.poll(scrollTop).toBeLessThan(end - 300);
    const readingTop = await scrollTop();
    if (width > 800) {
      for (const name of ['Hide chat sidebar', 'Show chat sidebar']) {
        await page.getByRole('button', { name, exact: true }).click();
        await expect.poll(edgeGaps).toEqual([0, 0]);
        expect(await scrollTop()).toBeCloseTo(readingTop, 0);
      }
    }
    await draft.clear();
    await expect.poll(edgeGaps).toEqual([0, 0]);
    expect(await scrollTop()).toBeCloseTo(readingTop, 0);
    await page.getByRole('button', { name: 'Latest turn', exact: true }).click();
    await expectLastActionsClear();

    await page.getByRole('button', { name: 'Composer actions' }).click();
    await page.getByRole('menuitem', { name: 'Impersonate' }).click();
    const suggestion = page.getByRole('region', { name: 'Suggested turn' });
    await expect(suggestion.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
    await expectLastActionsClear();
    const suggestionTop = await suggestion.evaluate(node => node.getBoundingClientRect().top);
    expect(await lastActions.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThan(suggestionTop);
    await page.setViewportSize({ width, height: 360 });
    await draft.fill('I wait beside the lantern.\n'.repeat(15));
    await expect.poll(edgeGaps).toEqual([0, 0]);
    expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual([0, 0]);
  });
}
