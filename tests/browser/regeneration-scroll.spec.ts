import { expect } from '@playwright/test';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';

for (const entry of ['arrow', 'dialog', 'short chat'] as const) {
  test(`keeps the chat bottom steady while regeneration waits for the provider (${entry})`, async ({ page }) => {
    const short = entry === 'short chat';
    await page.setViewportSize({ width: entry === 'dialog' ? 390 : 1280, height: 844 });
    const scene = await setupScene(page);
    const previousReply = 'The previous reply remains readable.';
    await scene.write(`/api/__test/transcripts/${scene.chatId}`, {
      revision: (await scene.state()).revision,
      turns: [
        { user: 'I approach the ferry.', assistant: 'The keeper waits.', complete: true },
        { user: 'I ask about the lantern.', assistant: short ? previousReply : previousReply + '\n\n' + 'The keeper looks out at the water.\n\n'.repeat(30), complete: true },
      ],
    }, 'PUT');
    await page.reload();
    await scene.setMode('hold-first-token');

    const story = page.locator('.transcript');
    const turn = page.getByRole('article', { name: 'Turn 2', exact: true });
    const reply = turn.locator('.part.assistant > .prose');
    const gap = () => turn.evaluate(node => {
      const composer = document.querySelector('.composer')!;
      return composer.getBoundingClientRect().top - node.getBoundingClientRect().bottom;
    });
    await expect(reply).toContainText(previousReply);
    await expect.poll(() => story.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThan(2);
    const initialGap = await gap();
    if (entry !== 'dialog') await turn.getByRole('button', { name: 'Next response', exact: true }).click();
    else {
      await turn.getByRole('button', { name: 'Regenerate…', exact: true }).click();
      await page.getByRole('dialog', { name: 'Regenerate', exact: true })
        .getByRole('button', { name: 'Regenerate', exact: true }).click();
    }

    await expect(turn.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
    await expect(reply).toHaveText('Connecting…');
    await expect.poll(async () => (await scene.calls()).length).toBe(1);
    if (short) {
      expect(initialGap).toBeGreaterThan(65);
      await expect.poll(() => gap()).toBeGreaterThan(65);
    } else {
      expect(initialGap).toBeLessThan(65);
      await expect.poll(async () => Math.abs(initialGap - await gap())).toBeLessThan(4);
    }

    await scene.write('/__test/finish', {});
    await expect(reply).toContainText('The lantern');
    await expect(reply).not.toContainText(previousReply);
    if (!short) await expect.poll(async () => Math.abs(initialGap - await gap())).toBeLessThan(4);
    await scene.write('/__test/finish', {});
    await expect(reply).toContainText('The lantern flickers.');
  });
}
