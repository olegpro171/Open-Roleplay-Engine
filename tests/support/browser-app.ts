import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../../src/server/app.js';
import type { LauncherUpdateFile } from '../../src/server/launcher-update.js';
import type { PublishLanHostname } from '../../src/server/lan-publication.js';
import { AppError } from '../../src/core/errors.js';
import { message } from '../../src/shared/localization.js';
import { changeSchema } from '../../src/shared/changes.js';
import { revisionSchema } from '../../src/shared/contracts.js';
import { importedTurnsSchema, transcriptRequestLimit } from '../../src/shared/library.js';
import { z } from 'zod';
import { startMockProvider } from './mock-provider.js';
import { seedTranscript } from './transcript-fixture.js';
import { seedStory } from './story-fixture.js';

type BrowserAppOptions = {
  starterChat?: boolean;
  clientDirectory?: string;
  publishHostname?: PublishLanHostname;
  launcherUpdate?: LauncherUpdateFile;
};

export async function startBrowserApp(port = 0, { starterChat = true, clientDirectory = resolve('dist/client'), publishHostname, launcherUpdate }: BrowserAppOptions = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'roleplay-browser-'));
  let application: Awaited<ReturnType<typeof createApp>> | undefined;
  let provider: Awaited<ReturnType<typeof startMockProvider>> | undefined;
  let closing: Promise<void> | undefined;
  let lanHostname: string | null = 'ore-browser.local';
  const close = () => closing ??= (async () => {
    try { await application?.app.close(); }
    finally {
      try { await provider?.close(); }
      finally { rmSync(directory, { recursive: true, force: true }); }
    }
  })();
  try {
    // Keep the index and its hashed assets together when a later build clears dist/client.
    const staticDirectory = join(directory, 'client');
    cpSync(clientDirectory, staticDirectory, { recursive: true });
    const mock = await startMockProvider();
    provider = mock;
    application = await createApp({ database: join(directory, 'chat.sqlite'), staticDirectory, launcherUpdate,
      lan: { publishHostname: publishHostname ?? null, hostname: async () => {
        if (lanHostname === null) throw new AppError(503, 'lan_hostname_unavailable', message('errors.the_computer_s_local_hostname_could_not_be'));
        return lanHostname;
      }, interfaces: () => [{ id: 'browser-fixture:127.0.0.1', name: 'browser-fixture', address: '127.0.0.1', netmask: '255.0.0.0', prefix: 8 }] },
    });
    const { app, coordinator, store } = application;
    if (starterChat) seedStory(store);
    // These fixture controls exist only in test processes, never in the application.
    app.get('/__test/endpoint', async () => ({ endpoint: mock.url }));
    app.post('/__test/mode', async request => { mock.setMode((request.body as { mode: Parameters<typeof mock.setMode>[0] }).mode); return {}; });
    app.post('/__test/finish', async () => { mock.finishAll(); return {}; });
    app.get('/__test/requests', async () => mock.requests);
    app.post('/__test/change', async request => { coordinator.changed(changeSchema.parse(request.body)); return {}; });
    app.put('/api/__test/transcripts/:chatId', { bodyLimit: transcriptRequestLimit }, async request => {
      const { chatId } = z.object({ chatId: z.string() }).parse(request.params);
      const { revision, turns } = z.object({ revision: revisionSchema, turns: importedTurnsSchema }).parse(request.body);
      const saved = seedTranscript(store, revision, chatId, turns);
      coordinator.changed({ kind: 'chat', chatId, detail: 'state' });
      return { revision: saved };
    });
    const url = await app.listen({ host: '127.0.0.1', port });
    return { url, close, store, setUsageDetails: mock.setUsageDetails, setLanHostname: (value: string | null) => { lanHostname = value; } };
  } catch (error) {
    await close();
    throw error;
  }
}
