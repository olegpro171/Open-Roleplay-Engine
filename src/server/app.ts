import { ChatGPTAuth } from './chatgpt-auth.js';
import { ChatGPTProvider, discoverChatGPTModels } from '../provider/chatgpt.js';
import { chatGPTEndpoint, chatGPTResponsesUrl } from '../shared/chatgpt.js';
import { providerUrl, type ProviderResource } from '../shared/provider-endpoint.js';
import { builtinCatalogToken } from '../persistence/builtin-presets.js';
import { cacheStatistics, resetCacheStatistics } from '../persistence/cache-statistics.js';
import { resetCacheStatisticsSchema } from '../shared/cache-statistics.js';
import { inspectedReasoning, inspectedRequest, inspectedResponse } from '../persistence/request-history.js';
import { savedResponseSchema } from '../shared/request-response.js';
import { captureResponse } from './response-inspection.js';
import { inspectorHistoryQuery, inspectorSourceSchema } from '../shared/request-history.js';
import { Readable } from 'node:stream';
import { diagnosticMessage, message } from '../shared/localization.js';
import { editedPartSchema, turnEditCommandSchema } from '../shared/guidance.js';
import { authorNoteStatusSchema } from '../shared/author-note.js';
import { copyBranchSchema, renameBranchSchema } from '../shared/branches.js';
import { storyDeletionImpact } from '../persistence/deletion-review.js';
import { refreshContext } from '../core/context-refresh.js';
import * as commands from './command-schemas.js';
import { memoryImpactTokenSchema } from '../shared/memory-cleanup.js';
import { buildInfo } from './installation.js';
import { LauncherUpdateObserver, type LauncherUpdateFile } from './launcher-update.js';
import { BackupService } from './backups.js';
import { attachmentDisposition, Downloads } from './downloads.js';
import { downloadTokenSchema } from '../shared/downloads.js';
import { backupLimits, backupTableSchema, dataCommandSchema, type BackupProgress, type ReportBackupProgress } from '../shared/backups.js';
import { protectedFilePasswordSchema } from '../shared/protected-files.js';
import { filePasswordFromHeader } from './protected-files.js';
import { connectionExportSchema, connectionImportSchema } from '../shared/connection-files.js';
import { exportConnection, importConnection } from './connection-files.js';
import { createReadStream } from 'node:fs';
import { createHash, X509Certificate } from 'node:crypto';
import { promptDiagnostics } from '../core/prompt-diagnostics.js';
import { TurnPictureUploads, turnPicturesRoute } from './turn-pictures.js';
import { turnPictureQuery } from '../shared/turn-pictures.js';
import { PictureProcessor, pictureAnalysis, pictureBytes, pictureDigest } from './pictures.js';
import { pictureBase64Schema, pictureBase64Limit } from '../shared/pictures.js';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import staticFiles from '@fastify/static';
import { renderSVG } from 'uqr';
import { z, ZodError } from 'zod';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import type { ServerOptions } from 'node:https';
import { exportKind, exportQuery, libraryExport } from './library-export.js';
import { importPersonas } from '../core/cards.js';
import { hasPromptMarker, librarySaveRequestLimit, libraryCommandSchema, libraryKindSchema, createChatSchema, importChatSchema, importBranchSchema, transcriptRequestLimit } from '../shared/library.js';
import { libraryDeletionCommandSchema, libraryDeletionQuerySchema, presetBookmarkChange } from '../shared/library-deletion.js';
import { ChatDefaultsSettings } from './chat-defaults.js';
import { readCardFile, readCharacterCardFile, readCharacterCardUpload } from './card-import.js';
import { characterCardLimits } from '../shared/character-card-limits.js';
import { AppError, BackupValidationError } from '../core/errors.js';
import { assembleRequest, estimatePromptTextTokens } from '../core/prompt.js';
import { estimateCharacterTextTokens } from '../core/character-prompt.js';
import { modelText } from '../core/model-text.js';
import { countNonblankText, countText, withRequestMessageTokens } from '../core/tokens.js';
import type { SummaryTokenCount } from '../shared/context.js';
import { previewCommand, previewStory } from './story-preview.js';
import { prunePreUpgradeSnapshots } from '../persistence/schema-backup.js';
import { Store } from '../persistence/store.js';
import { StoryReader } from '../persistence/story-reader.js';
import { searchBranch } from '../persistence/branch-search.js';
import { BranchRegexSearch } from './branch-search-work.js';
import { branchSearchQuerySchema } from '../shared/branch-search.js';
import { turnPinSchema, storyWindowSchema, transcriptQuerySchema } from '../shared/transcript.js';
import { manualTurnSchema, manualVariantSchema } from '../shared/manual-turns.js';
import { fetchModels, OpenAICompatibleProvider, ProviderResponseError, type Provider } from '../provider/openai.js';
import { impersonateSchema, passwordSchema, regenerateSchema, retrySchema, revisionSchema, saveSettingsSchema, submissionSchema, generationIdentitySchema, generationPageSchema, requestEstimate, type ChatSnapshot, type ChatToolsSnapshot, type MemorySnapshot } from '../shared/contracts.js';
import { regenerationDraftSaveSchema } from '../shared/regeneration-draft.js';
import { composerDraftSaveSchema, sameComposerEdit } from '../shared/composer-draft.js';
import { eventHeartbeatMs, type Change } from '../shared/changes.js';
import { Auth, isLocalSession, sessionHash, sessionSeconds } from './auth.js';
import { libraryResult, writeResult } from './operator-output.js';
import { executeLocal } from './operator-local.js';
import { removesLibraryItems } from './operator-library.js';
import { Operator } from './operator.js';
import { checkOperatorGroup, isOperatorRequest, operatorPermissions } from './operator-tools.js';
import { GenerationCoordinator } from './coordinator.js';
import { contextPlan } from '../core/context-plan.js';
import { inspectPreparation, replayChangesSelection } from '../core/context-replay.js';
import { importLorebook } from '../core/lorebook-formats.js';
import { resolveRequestLore } from './lore-resolution.js';
import { LanAccess } from './lan.js';
import type { PublishLanHostname } from './lan-publication.js';
import { isLoopback } from './lan-policy.js';
import type { LanInterface } from '../shared/lan.js';
import { AppearanceSettings } from './appearance.js';
import { defaultAppearance } from '../shared/appearance.js';
import { faviconLinks, installIconLinks } from '../shared/favicon.js';
import { ChatBehaviorSettings } from './chat-behavior.js';
import { Languages } from './languages.js';
import { dirname } from 'node:path';
import { languageLimits, localeSchema } from '../shared/localization.js';
import { ImportValidationError, parseImport } from '../core/import-validation.js';
import { validationMessage } from '../shared/localization-validation.js';
import { summaryFileBytes, summaryFileSchema, summaryImportCommandSchema, summaryUploadBytes } from '../shared/summary-file.js';
import { portableDownloadFilename } from '../shared/downloads.js';

const contentSecurityPolicy = (styleNonce?: string, startupScriptHash?: string) => `default-src 'self'; script-src 'self'${startupScriptHash ? ` 'sha256-${startupScriptHash}'` : ''}; style-src 'self'${styleNonce ? ` 'nonce-${styleNonce}'` : ''}; connect-src 'self'; img-src 'self' data: https: http:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;
const isBinaryUpload = (request: FastifyRequest) => request.headers['content-type'] === 'application/octet-stream';
const binaryRoutes = new Set([turnPicturesRoute, '/api/data/stages', '/api/library/characters/preview', '/api/library/import']);
const sessionCommands = new Set(['/api/session', '/api/setup', '/api/login', '/api/logout']);
function isApiMutation(method: string, route: string) {
  return route.startsWith('/api/') && method !== 'GET' && method !== 'HEAD'
    && !(method === 'POST' && sessionCommands.has(route));
}
const characterSaveRequestLimit = characterCardLimits.recordBytes + pictureBase64Limit + 100_000;

export async function createApp(options: {
  database: string; databaseMustExist?: boolean; staticDirectory?: string; migrationsDirectory?: string; languagesDirectory?: string;
  provider?: Provider; https?: ServerOptions;
  launcherUpdate?: LauncherUpdateFile;
  listen?: { host: string; port: number; signal: AbortSignal; onBound: () => void };
  lan?: { interfaces?: () => LanInterface[]; hostname?: () => Promise<string>; publishHostname?: PublishLanHostname | null; settingsFile?: string };
}) {
  const launcherUpdates = options.launcherUpdate && new LauncherUpdateObserver(options.launcherUpdate);
  const pictures = new PictureProcessor();
  const uploadShutdown = new AbortController();
  const turnUploads = new TurnPictureUploads(pictures, uploadShutdown.signal);
  let processingCard = false;
  async function withCardProcessing<T>(run: () => Promise<T>): Promise<T> {
    if (processingCard) throw new AppError(429, 'card_processing_busy', message('errors.character_card_processing_busy'));
    processingCard = true;
    try { return await run(); }
    finally { processingCard = false; }
  }
  let registration: ChatGPTAuth | undefined;
  // The owner is created after startup on a fresh installation.
  const chatGPT = () => registration ??= new ChatGPTAuth(options.database, auth.ownerIdentity());
  async function withChatGPTToken<T>(accountId: string, signal: AbortSignal, run: (token: string) => Promise<T>) {
    const session = chatGPT();
    const token = await session.token(accountId, signal);
    signal.throwIfAborted();
    try { return await run(token); }
    catch (error) {
      if (error instanceof AppError && error.localized?.key === 'chatgpt.access_rejected') session.invalidate(accountId, token);
      throw error;
    }
  }
  const compatible = new OpenAICompatibleProvider();
  const plan = new ChatGPTProvider();
  const provider: Provider = options.provider ?? {
    async stream(request, apiKey, signal, ...callbacks) {
      if (!request.chatgptAccountId) return compatible.stream(request, apiKey, signal, ...callbacks);
      if (apiKey || request.endpoint !== chatGPTResponsesUrl) throw new AppError(422, 'invalid_connection', message('chatgpt.invalid_settings'));
      return withChatGPTToken(request.chatgptAccountId, signal, token => plan.stream(request, token, signal, ...callbacks));
    },
  };
  const chatBehavior = new ChatBehaviorSettings(`${options.database}.chat-behavior.json`);
  const chatDefaults = new ChatDefaultsSettings(`${options.database}.chat-defaults.json`);
  function openDatabaseServices() {
    const store = new Store(options.database, options.migrationsDirectory, { mustExist: options.databaseMustExist });
    try {
      chatDefaults.recoverReplacement(store, true);
      return {
        store, storyReader: new StoryReader(store), auth: new Auth(store),
        coordinator: new GenerationCoordinator(store, provider, () => chatBehavior.status().settings),
        backups: new BackupService(store, options.database, options.migrationsDirectory, () => {
          const { prompts, contexts } = chatDefaults.status().settings;
          return [prompts, contexts].filter((id): id is string => typeof id === 'string');
        }),
      };
    } catch (error) { store.close(); throw error; }
  }
  let services: ReturnType<typeof openDatabaseServices> | undefined;
  function publicSnapshot(id: string): ChatSnapshot {
    const { loreState: _state, loreResolution: _resolution, ...snapshot } = store.snapshot(id);
    return { ...snapshot, promptDiagnostics: promptDiagnostics(snapshot.sources, snapshot.settings, snapshot.turns.some(turn => turn.pinned)), sources: { ...snapshot.sources, lorebook: undefined }, generations: snapshot.generations.map(generation => ({ ...generation,
      ...(generation.status === 'running' ? coordinator.liveGeneration(generation.id) : {}),
      request: generation.request?.lore ? { ...generation.request, lore: { ...generation.request.lore, detailsAvailable: true, outcomes: [], diagnostics: [], scan: [], stateBefore: {}, stateDelta: {} } } : generation.request,
    })) };
  }
  function mutationSnapshot(request: FastifyRequest) {
    const id = chatId(request.params);
    // Current web commands reconcile through scoped notifications. Preserve the
    // full legacy response for callers that explicitly rely on that contract.
    return request.headers.prefer === 'return=minimal'
      ? { ok: true, revision: store.chatHeader(id).revision }
      : publicSnapshot(id);
  }
  const appearance = new AppearanceSettings(`${options.database}.appearance.json`);
  const languages = new Languages(options.languagesDirectory ?? join(dirname(options.database), 'languages'));
  const legacyHttps = Boolean(options.https);
  const app = Fastify({ logger: false, bodyLimit: 1_000_000, ...(options.https ? { https: options.https } : {}) });
  const operator = new Operator(options.database, {
    epoch: () => backups.persistence.epoch,
    writeResult: (args, output, library) => writeResult(store, args, output, library),
    removesPictures: (chat, turn, part, input) => {
      const command = turnEditCommandSchema.safeParse(input);
      return command.success && !store.guidance.editReceipt(chat, command.data.requestId)
        && store.turnPictures.removesPictures(chat, turn, part, command.data.text);
    },
    removesItems: (id, input) => removesLibraryItems(store, id, input),
    bookmarked: (kind, id) => chatDefaults.status().settings[kind] === id,
    local: async command => {
      chatDefaults.recoverReplacement(store);
      return executeLocal(store, coordinator, regexSearch, command);
    },
    library: (name, input) => libraryResult(store, name, input),
    execute: async command => app.inject({
      ...command,
      headers: {
        ...command.headers, host: 'localhost', origin: legacyHttps ? 'https://localhost' : 'http://localhost',
        ...(command.method === 'GET' ? {} : { 'content-type': Buffer.isBuffer(command.payload) ? 'application/octet-stream' : 'application/json' }),
      },
    }),
  });
  const lan = new LanAccess(options.lan?.settingsFile ?? `${options.database}.lan.json`, (request, response) => app.routing(request, response), {
    // LAN startup runs after database initialization, including on the bound-listener path.
    passwordStatus: () => {
      if (!services) throw new Error('Owner storage is unavailable.');
      return services.auth.passwordStatus();
    },
    interfaces: options.lan?.interfaces, hostname: options.lan?.hostname, publishHostname: options.lan?.publishHostname,
    unavailable: legacyHttps ? message('lan_settings.legacy_https') : undefined,
  });
  // The actual listener stays bound through migration. Early HTTP requests must
  // never reach a route (including session setup) before its services are ready.
  let acceptingRequests = false;
  app.addHook('onRequest', async (_request, reply) => {
    if (!acceptingRequests) return reply.header('Cache-Control', 'no-store').code(503).send();
    chatDefaults.recoverReplacement(store);
  });
  // Embedded callers start Fastify after createApp returns. The server entry
  // starts LAN explicitly after binding the local port and opening the Store.
  app.addHook('onReady', async () => { if (acceptingRequests) await lan.start(); });
  await app.register(cookie);
  const downloads = new Downloads();
  const regexSearch = new BranchRegexSearch();
  app.addContentTypeParser('application/octet-stream', (_request, payload, done) => done(null, payload));
  const mutations = new Set<string>();
  const executingMutations = new Set<string>();
  const checkEpoch = (request: FastifyRequest) => {
    if (!request.routeOptions.url?.startsWith('/api/data/') && (request.headers['x-ore-epoch'] ?? 'initial') !== backups.persistence.epoch) {
      throw new AppError(409,'dataset_changed',message("errors.application_data_was_imported_or_wiped_reopen_the"));
    }
  };
  const releaseIngress = (id: string) => {
    // A disconnected browser does not stop an already executing asynchronous save.
    if (!executingMutations.has(id)) mutations.delete(id);
  };
  app.addHook('onResponse',async request => { releaseIngress(request.id); });
  app.addHook('onRequestAbort',async request => { releaseIngress(request.id); });
  app.addHook('onTimeout',async request => { releaseIngress(request.id); });
  app.addHook('onRoute',route => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    if (!methods.some(method => isApiMutation(method, route.url))) return;
    const handler = route.handler;
    route.handler = async function(request,reply) {
      if (!isApiMutation(request.method, route.url)) return handler.call(this,request,reply);
      chatDefaults.recoverReplacement(store);
      // A password change can revoke a remote session during body parsing.
      if (!isDesktopRequest(request) && !auth.authenticated(request.cookies.session)) {
        throw new AppError(401, 'login_required', message('errors.sign_in_to_continue'));
      }
      // Recheck after body parsing/prehandlers, including interrupted ingress.
      checkEpoch(request);
      // Use the routed target before any command receipt, write or provider work.
      checkOperatorGroup(store, request.raw, request.params);
      executingMutations.add(request.id);
      mutations.add(request.id);
      try { return await handler.call(this,request,reply); }
      finally { executingMutations.delete(request.id); mutations.delete(request.id); }
    };
  });
  const requireExclusive = (id: string) => {
    if ([...mutations].some(active => active !== id) || coordinator.hasActiveWork()) throw new AppError(409, 'data_management_busy', message("errors.wait_for_other_saves_uploads_responses_and_memory"));
    store.ensureIdle();
  };

  const usesHttps = (request: FastifyRequest) => legacyHttps || lan.isLanRequest(request.raw);
  const sessionCookie = (request: FastifyRequest) => ({ httpOnly: true, secure: usesHttps(request), sameSite: 'strict', path: '/' } as const);
  const setSession = (request: FastifyRequest, reply: FastifyReply, token: string, maxAge = sessionSeconds) => {
    reply.header('Set-Cookie', app.serializeCookie('session', token, { ...sessionCookie(request), maxAge }));
  };
  const renewedSessions = new WeakMap<FastifyRequest, string>();
  const sendRenewedSession = (request: FastifyRequest, reply: FastifyReply) => {
    const token = renewedSessions.get(request);
    if (!token) return;
    renewedSessions.delete(request);
    // A slow response can finish after sign-out or a wipe. Only reissue a live cookie,
    // and use its remaining lifetime so a slow response cannot move the browser deadline past the server's.
    const seconds = auth.remainingSessionSeconds(token);
    if (seconds > 0) setSession(request, reply, token, seconds);
  };
  app.addHook('onSend', (request, reply, payload, done) => {
    sendRenewedSession(request, reply);
    done(null, payload);
  });
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-ORE-Epoch', backups.persistence.epoch);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Content-Security-Policy', contentSecurityPolicy());
    if (!legacyHttps && !localHost(request) && !lan.isLanRequest(request.raw)) {
      throw new AppError(403, 'lan_access_denied', message("errors.open_the_local_address_on_the_server_computer"));
    }
    // A desktop cookie must never authenticate on a phone listener, even when
    // a browser sends it on a request to another port on the same host.
    const cookie = request.cookies.session;
    if (cookie && !isDesktopRequest(request) && (isLocalSession(cookie) || !auth.passwordStatus().passwordSet)) {
      delete request.cookies.session;
    }
    // The router normalizes the wire URL before dispatch. Access rules must
    // follow the registered handler, including when URL spellings differ.
    const path = request.routeOptions.url;
    if (!path?.startsWith('/api/')) return;
    reply.header('Cache-Control', 'no-store');
    if (!['GET', 'HEAD'].includes(request.method)) {
      const expectedOrigin = `${usesHttps(request) ? 'https' : 'http'}://${request.host}`;
      const allowsBinary = request.method === 'POST' && binaryRoutes.has(path);
      if (request.headers.origin !== expectedOrigin || !(request.headers['content-type']?.startsWith('application/json') || (allowsBinary && isBinaryUpload(request)))) {
        throw new AppError(403, 'invalid_origin', message("errors.commands_must_come_from_this_application_with_a"));
      }
    }
    const publicLanguageRead = request.method === 'GET' && (path === '/api/localization' || path === '/api/localization/:locale');
    const publicSessionCommand = request.method === 'POST' && (path === '/api/setup' || path === '/api/login');
    if (publicLanguageRead || publicSessionCommand) return;
    const token = request.cookies.session;
    const logout = request.method === 'POST' && path === '/api/logout';
    if (isOperatorRequest(request.raw, path)) {
      if (!auth.hasOwner()) throw new AppError(401, 'login_required', message('errors.sign_in_to_continue'));
    } else if (path === '/api/session' && request.method === 'POST' && isDesktopRequest(request)) {
      // The handler opens or renews a desktop session after validating the body.
      return;
    } else if (token && (logout ? auth.authenticated(token) : auth.renewSession(token))) {
      if (!logout) renewedSessions.set(request, token);
    } else if (path !== '/api/session' || !['GET', 'HEAD', 'POST'].includes(request.method)) {
      throw new AppError(401, 'login_required', message("errors.sign_in_to_continue"));
    }
    if (isApiMutation(request.method, path)) {
      checkEpoch(request);
      mutations.add(request.id);
    }
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ImportValidationError) return reply.code(error.status).send({ code: error.code, message: error.message, issues: error.issues });
    if (error instanceof AppError) return reply.code(error.status).send({ code: error.code, message: error.message, ...(error.localized ? { localized: error.localized } : {}), ...(error instanceof BackupValidationError ? { details: error.details } : {}) });
    if (error instanceof ZodError) return reply.code(400).send({ code: 'invalid_input', message: error.issues.map((issue) => `${issue.path.join('.') || 'Input'}: ${issue.message}`).join('; '), issues: error.issues.slice(0, 100).map(issue => ({ path: issue.path.join('.'), localized: validationMessage(issue) })) });
    const status = (error as { statusCode?: number }).statusCode;
    if (status === 413 && request.routeOptions.bodyLimit === transcriptRequestLimit) {
      const localized = message('importErrors.upload_too_large');
      return reply.code(413).send({ code: 'transcript_too_large', message: localized.fallback, localized });
    }
    if (status === 413 && request.routeOptions.bodyLimit === summaryUploadBytes) {
      return reply.code(413).send({ code: 'summary_file_too_large', ...diagnosticMessage(message('summary_file.too_large')) });
    }
    return reply.code(status && status < 500 ? status : 500).send({ code: 'request_failed', ...diagnosticMessage(message('errors.request_could_not_be_completed')) });
  });
  app.get('/api/about', async () => buildInfo());
  app.get('/api/localization', async (_request, reply) => { reply.header('Cache-Control', 'no-store'); return languages.status(); });
  app.get('/api/localization/:locale', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return languages.get(localeSchema.parse(z.object({ locale: z.string() }).parse(request.params).locale));
  });
  app.post('/api/localization/reload', async () => languages.reload());
  app.post('/api/localization/import', { bodyLimit: languageLimits.bytes + 100_000 }, async request => {
    const input = z.object({ pack: z.unknown(), expectedRevision: z.string().regex(/^[0-9a-f]{64}$/).nullable() }).strict().parse(request.body);
    return languages.save(input.pack, input.expectedRevision);
  });
  app.get('/api/application/chat-behavior', async () => chatBehavior.status());
  app.put('/api/application/chat-behavior', async request => {
    const result = chatBehavior.save(request.body);
    coordinator.changed({ kind: 'settings', setting: 'chat-behavior' });
    return result;
  });
  app.get('/api/application/appearance', async () => appearance.status());
  app.get('/api/application/chat-defaults', async () => chatDefaults.status());
  app.put('/api/application/chat-defaults', async request => {
    const result = chatDefaults.save(request.body, store);
    coordinator.changed({ kind: 'settings', setting: 'chat-defaults' });
    return result;
  });
  app.put('/api/application/appearance', async request => {
    const result = appearance.save(request.body);
    coordinator.changed({ kind: 'settings', setting: 'appearance' });
    return result;
  });
  const localHost = (request: FastifyRequest) => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(request.hostname);
  const isDesktopRequest = (request: FastifyRequest) => isLoopback(request.ip) && localHost(request) && !lan.isLanRequest(request.raw);
  function requireDesktop(request: FastifyRequest) {
    if (!isDesktopRequest(request)) throw new AppError(403, 'desktop_required', message('errors.desktop_required'));
  }
  app.get('/api/chatgpt/accounts', async request => {
    requireDesktop(request);
    return { accounts: chatGPT().accounts(), ...chatGPT().status() };
  });
  app.post('/api/chatgpt/start', async request => {
    requireDesktop(request);
    const { accountId } = z.strictObject({ accountId: z.uuid().optional() }).parse(request.body);
    return chatGPT().start(accountId);
  });
  app.post('/api/chatgpt/cancel', async request => {
    requireDesktop(request);
    const { attemptId } = z.strictObject({ attemptId: z.uuid() }).parse(request.body);
    chatGPT().cancel(attemptId);
    return { ok: true };
  });
  app.post('/api/chatgpt/sign-out', async request => {
    requireDesktop(request);
    const { accountId } = z.strictObject({ accountId: z.uuid() }).parse(request.body);
    await chatGPT().signOut(accountId);
    return { ok: true };
  });
  app.get('/api/application/operator', async request => {
    requireDesktop(request);
    return operator.status();
  });
  app.put('/api/application/operator', async request => {
    requireDesktop(request);
    return operator.save(request.body);
  });
  app.post('/api/application/operator/clear', async request => {
    requireDesktop(request);
    z.strictObject({}).parse(request.body);
    return operator.clear();
  });
  app.get('/api/application/lan', async request => lan.status(isDesktopRequest(request)));
  app.get('/api/application/lan/certificate', async (request, reply) => {
    requireDesktop(request);
    const root = new X509Certificate(await lan.publicRoot());
    return reply.type('application/x-x509-ca-cert')
      .header('Content-Disposition', 'attachment; filename="ORE-phone-root.crt"').send(root.raw);
  });
  app.post('/api/application/lan/certificate', async request => {
    requireDesktop(request);
    return lan.manageCertificate(request.body);
  });
  app.get('/api/application/lan/qr', async (request, reply) => {
    requireDesktop(request);
    const { runtime } = lan.status(true);
    if (runtime.state !== 'listening') throw new AppError(409, 'lan_unavailable', message('errors.the_local_network_changed'));
    // Only the committed listener supplies the destination. The QR carries no credential.
    return reply.type('image/svg+xml').send(renderSVG(runtime.url, { border: 4, ecc: 'M' }));
  });
  app.put('/api/application/lan', async request => {
    if (!isDesktopRequest(request)) throw new AppError(403, 'local_settings_only', message("errors.change_lan_settings_from_the_local_address_on"));
    return lan.save(request.body);
  });
  function initializeDefaults() {
    // Retry a failed preferences write before establishing a new owner identity.
    if (options.database !== ':memory:' && !auth.hasOwner()) chatDefaults.initialize();
  }
  function sessionStatus(request: FastifyRequest) {
    return { authenticated: auth.authenticated(request.cookies.session), desktop: isDesktopRequest(request) };
  }
  app.get('/api/session', async request => sessionStatus(request));
  app.post('/api/session', async (request, reply) => {
    z.strictObject({}).parse(request.body);
    if (!isDesktopRequest(request)) return sessionStatus(request);
    initializeDefaults();
    setSession(request, reply, auth.localSession(request.cookies.session));
    return { authenticated: true, desktop: true };
  });
  app.put('/api/application/password', async request => {
    requireDesktop(request);
    if (operatorPermissions(request.raw)) throw new AppError(403, 'desktop_required', message('errors.desktop_required'));
    const { password, passwordRevision } = passwordSchema.extend({ passwordRevision: z.uuid() }).parse(request.body);
    await auth.setPassword(password, passwordRevision);
    coordinator.changed();
    return lan.status(true);
  });
  // Compatibility for clients that provision a first password together with a session.
  app.post('/api/setup', async (request, reply) => {
    if (!isDesktopRequest(request)) throw new AppError(403, 'local_setup_only', message("errors.create_the_owner_account_from_the_server_computer"));
    const { password } = passwordSchema.parse(request.body);
    initializeDefaults();
    setSession(request, reply, await auth.setup(password));
    return { ok: true };
  });
  app.post('/api/login', async (request, reply) => {
    const { password } = passwordSchema.parse(request.body);
    setSession(request, reply, await auth.login(password, request.ip));
    return { ok: true };
  });
  app.post('/api/logout', async (request, reply) => {
    auth.logout(request.cookies.session);
    reply.clearCookie('session', sessionCookie(request));
    coordinator.changed();
    return { ok: true };
  });

  const stageParams = z.object({ stageId: z.string().uuid() });
  const owner = (token?: string) => sessionHash(token ?? '');
  app.get('/api/downloads/:token', async (request, reply) => {
    const { token } = z.object({ token: downloadTokenSchema }).parse(request.params);
    const download = downloads.open(token, owner(request.cookies.session), isDesktopRequest(request));
    reply.type('application/octet-stream')
      .header('Content-Length', download.length)
      .header('Content-Disposition', attachmentDisposition(download.filename));
    if ('bytes' in download.source) {
      reply.raw.once('finish', () => download.release(request.method !== 'HEAD' && reply.statusCode === 200));
      reply.raw.once('close', () => download.release());
      return reply.send(download.source.bytes);
    }
    const stream = createReadStream(download.source.path);
    let streamClosed = false, responseEnded = false, completed = false;
    const release = () => { if (streamClosed && responseEnded) download.release(completed); };
    stream.once('close', () => { streamClosed = true; release(); });
    reply.raw.once('finish', () => { responseEnded = true; completed = request.method !== 'HEAD' && reply.statusCode === 200; release(); });
    reply.raw.once('close', () => { responseEnded = true; stream.destroy(); release(); });
    return reply.send(stream);
  });
  const progressIdSchema = z.string().uuid();
  const backupProgress = new Map<string, BackupProgress | null>();
  async function withBackupProgress<T>(request: FastifyRequest, id: string | undefined, action: (report?: ReportBackupProgress) => Promise<T>) {
    if (!id) return action();
    const key = owner(request.cookies.session) + id;
    if (backupProgress.has(key)) throw new AppError(409, 'backup_busy', message('errors.protected_file_busy'));
    backupProgress.set(key, null);
    try { return await action((phase, done, total) => { backupProgress.set(key, { phase, done, total }); }); }
    finally { backupProgress.delete(key); }
  }
  app.get('/api/data/backup-progress/:id', async (request, reply) => {
    const { id } = z.object({ id: progressIdSchema }).parse(request.params);
    reply.header('Cache-Control', 'no-store');
    return { progress: backupProgress.get(owner(request.cookies.session) + id) ?? null };
  });
  app.post('/api/data/backup', async (request, reply) => {
    requireDesktop(request);
    const { password, progressId } = protectedFilePasswordSchema.extend({ progressId: progressIdSchema.optional() }).parse(request.body);
    const file = await withBackupProgress(request, progressId, report => backups.export(password, report));
    if (reply.raw.destroyed) { file.cleanup(); return reply; }
    const filename = `ORE-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.orebackup`;
    if (request.headers.accept === 'application/json') return downloads.add(owner(request.cookies.session), filename, file, 'desktop');
    const stream = createReadStream(file.path);
    stream.once('close', file.cleanup);
    reply.type('application/octet-stream').header('Content-Disposition', `attachment; filename="${filename}"`);
    return reply.send(stream);
  });
  app.post('/api/data/stages', async (request, reply) => {
    const stream = z.instanceof(Readable).parse(request.body);
    try {
      const id = progressIdSchema.optional().parse(request.headers['x-ore-progress-id']);
      const password = filePasswordFromHeader(request.headers['x-ore-file-password']);
      return await withBackupProgress(request, id, report => backups.inspect(stream, owner(request.cookies.session), password, report));
    } catch (error) {
      if (!request.raw.complete) reply.header('Connection', 'close');
      throw error;
    }
  });
  app.get('/api/data/stages/:stageId', async request => {
    const { stageId } = stageParams.parse(request.params);
    const { offset, view } = z.object({
      offset: z.coerce.number().int().nonnegative().max(backupLimits.rows).default(0),
      view: z.literal('captured').optional(),
    }).strict().parse(request.query);
    const session = owner(request.cookies.session);
    return view === 'captured' ? backups.review(stageId, session, offset) : backups.refresh(stageId, session, offset);
  });
  app.delete('/api/data/stages/:stageId', async request => {
    const { stageId } = stageParams.parse(request.params); backups.cancel(stageId,owner(request.cookies.session)); return { ok: true };
  });
  app.get('/api/data/stages/:stageId/records/:table', async request => {
    const { stageId, table } = stageParams.extend({ table: backupTableSchema }).parse(request.params);
    const { offset, chat } = z.object({ offset: z.coerce.number().int().nonnegative().max(backupLimits.rows).default(0), chat: z.string().min(1).max(100).optional() }).strict().parse(request.query);
    return backups.page(stageId,owner(request.cookies.session),table,offset,chat);
  });
  app.get('/api/data/stages/:stageId/records/:table/:key', async request => {
    const { stageId, table, key } = stageParams.extend({ table: backupTableSchema, key: z.coerce.number().int().positive() }).parse(request.params);
    const maxOffset = table === 'library' ? characterCardLimits.recordBytes : backupLimits.textBytes * 2;
    const { offset, field } = z.object({ offset: z.coerce.number().int().nonnegative().max(maxOffset).default(0), field: z.string().min(1).max(100).optional() }).strict().parse(request.query);
    return backups.leaf(stageId,owner(request.cookies.session),table,key,offset,field);
  });
  app.get('/api/data/stages/:stageId/image/:table/:key', async (request,reply) => {
    const { stageId, table, key } = stageParams.extend({ table: z.enum(['picture_assets','character_pictures']), key: z.coerce.number().int().positive() }).parse(request.params);
    return reply.type('image/png').send(backups.image(stageId,owner(request.cookies.session),table,key));
  });
  app.post('/api/data/stages/:stageId/import', async request => {
    const { stageId } = stageParams.parse(request.params); const input = dataCommandSchema.parse(request.body);
    const replay = backups.persistence.replay(input.requestId,`import:${input.digest}:${input.token}:${input.overwrite}`);
    if (replay) return replay;
    requireExclusive(request.id);
    const outcome = backups.commit(stageId,owner(request.cookies.session),input); coordinator.changed(); return outcome;
  });
  app.get('/api/data/wipe-preview', async request => {
    requireDesktop(request);
    return { token: backups.persistence.token, digest: '0'.repeat(64) };
  });
  app.post('/api/data/wipe', async request => {
    requireDesktop(request);
    const input = dataCommandSchema.parse(request.body);
    const replay = backups.persistence.replay(input.requestId,`wipe:${input.digest}:${input.token}:${input.overwrite}`);
    if (replay) return replay;
    requireExclusive(request.id);
    if (!input.overwrite) throw new AppError(409,'wipe_confirmation',message("errors.confirm_the_wipe_before_continuing"));
    const outcome = backups.persistence.commit(input,undefined,owner(request.cookies.session)); coordinator.changed(); return outcome;
  });

  const identity = z.string().min(1).max(100);
  const chatId = (params: unknown) => z.object({ chatId: identity.optional() }).parse(params ?? {}).chatId ?? 'main';
  const connectionKey = (input: { connectionId?: string; apiKey?: string }, url: string, resource: ProviderResource) =>
    input.apiKey ?? (input.connectionId ? store.keyForProviderRequest(input.connectionId, url, resource) : '');
  const discoverModels = async (endpoint: string, input: { connectionId?: string; apiKey?: string }, accountId?: string) => {
    if (!accountId) return fetchModels(endpoint, connectionKey(input, providerUrl(endpoint, 'models'), 'models'));
    if (endpoint !== chatGPTEndpoint || input.apiKey) throw new AppError(422, 'invalid_connection', message('chatgpt.invalid_settings'));
    const signal = AbortSignal.timeout(30_000);
    return withChatGPTToken(accountId, signal, token => discoverChatGPTModels(token, signal));
  };
  app.post('/api/models', async request => {
    const input = commands.modelsCommand.parse(request.body);
    return { models: await discoverModels(input.endpoint, input, input.chatgptAccountId) };
  });
  app.post('/api/connections/diagnose', async request => {
    const input = operatorPermissions(request.raw) ? commands.operatorDiagnostic.parse(request.body)
      : commands.diagnoseCommand.parse(request.body);
    if (input.action === 'check') {
      await discoverModels(input.connection.endpoint, input, input.connection.chatgptAccountId);
      const localized = message('libraries.connection_check_completed');
      return { message: localized.fallback, localized };
    }
    if ('requestId' in input && typeof input.requestId === 'string') {
      return store.operatorRequests.diagnose(input.requestId, input, () => testConnection(input));
    }
    return testConnection(input);
  });
  async function testConnection(input: z.infer<typeof commands.diagnoseCommand>) {
    const connection = input.connection;
    const preview = assembleRequest(connection, { title: 'Connection test', instructions: '', character: '', persona: '', targetInputTokens: connection.contextWindow - connection.maxOutputTokens }, [{ id: 'test', position: 1, complete: false, user: { id: 'test-user', revision: 0, text: 'Hi' }, assistant: { id: 'test-assistant', revision: 0, text: '' } }]);
    if (connection.chatgptAccountId && input.apiKey) throw new AppError(422, 'invalid_connection', message('chatgpt.invalid_settings'));
    const apiKey = connection.chatgptAccountId ? '' : connectionKey(input, preview.endpoint, 'chat/completions');
    let response = '';
    let completion;
    const testSeconds = 30;
    const deadline = AbortSignal.timeout(testSeconds * 1000);
    try {
      completion = await provider.stream(preview, apiKey, deadline, text => { response += text; });
    } catch (error) {
      // Diagnostics have no saved turn to retry or delete.
      const diagnostic = error instanceof ProviderResponseError ? error.compatibleDiagnostic : undefined;
      if (error instanceof ProviderResponseError && error.unexpected) {
        if (diagnostic && error.code === 'timeout' && deadline.aborted) {
          throw new AppError(500, 'request_failed', message('provider.test_timeout', { seconds: testSeconds }));
        }
        throw new AppError(500, 'request_failed', diagnostic ?? message('errors.request_could_not_be_completed'));
      }
      if (error instanceof AppError && !diagnostic) {
        if (error.code === 'incomplete_stream') throw new AppError(502, error.code, message('errors.connection_test_incomplete_stream'));
        if (error.code === 'empty_response') throw new AppError(502, error.code, message('errors.connection_test_empty_response'));
      }
      throw error;
    }
    if (!response.trim()) throw new AppError(502, 'empty_response', message('errors.connection_test_empty_response'));
    return { ...diagnosticMessage(message('libraries.connection_test_completed')), request: preview, response, usage: completion?.usage ?? null };
  }
  app.get('/api/library', async request => {
    const { knownRevision, knownBuiltinCatalog, includeLorebookUses } = z.object({
      knownRevision: z.coerce.number().int().nonnegative().optional(),
      knownBuiltinCatalog: z.string().regex(/^[0-9a-f]{64}$/).optional(),
      includeLorebookUses: z.enum(['true', 'false']).optional(),
    }).strict().parse(request.query);
    const catalogChanged = knownBuiltinCatalog !== undefined && knownBuiltinCatalog !== builtinCatalogToken;
    const snapshot = store.libraryUpdate(catalogChanged ? undefined : knownRevision, includeLorebookUses !== 'false');
    if ('unchanged' in snapshot) return snapshot;
    return {
      ...snapshot,
      promptTextTokens: Object.fromEntries(snapshot.prompts.map(preset => [preset.id, estimatePromptTextTokens(preset)])),
      participantTextTokens: Object.fromEntries([
        ...snapshot.characters.map(card => [card.id, estimateCharacterTextTokens(card)] as const),
        ...snapshot.personas.map(persona => [persona.id, countNonblankText(modelText(persona.name)) + countNonblankText(modelText(persona.description))] as const),
      ]),
    };
  });
  async function saveLibrary(request: FastifyRequest, id?: string) {
    const input = libraryCommandSchema.parse(request.body);
    if (id && input.kind !== 'characters') {
      const length = request.headers['content-length'];
      const bytes = length === undefined ? Buffer.byteLength(JSON.stringify(request.body)) : Number(length);
      if (bytes > librarySaveRequestLimit) throw new AppError(413, 'request_failed', message('errors.request_could_not_be_completed'));
    }
    if (input.kind === 'contexts') return { id: store.saveLibrary(input.revision, input.kind, input.data, id, undefined, undefined, input.memoryImpactToken) };
    if (input.kind !== 'characters') return { id: store.saveLibrary(input.revision, input.kind, input.data, id, input.kind === 'connections' ? input.apiKey : undefined) };
    const replay = store.replayCharacterSave(input, id);
    if (replay.found) return replay.result;
    store.checkCharacterSave(input, id);
    let prepared;
    if (input.picture?.mode === 'replace') prepared = await pictures.process(pictureBytes(input.picture.base64), input.picture.crop);
    if (input.picture?.mode === 'keep') {
      if (!id) throw new AppError(400, 'missing_picture', message("errors.a_new_character_has_no_saved_picture_to"));
      const { key, crop } = input.picture;
      return withCardProcessing(async () => {
        const recropped = await pictures.process(store.pictures.originalForCrop(id, key), crop);
        return store.saveCharacter(input, id, recropped);
      });
    }
    return store.saveCharacter(input, id, prepared);
  }
  app.post('/api/library', { bodyLimit: librarySaveRequestLimit }, async request => {
    const result = await saveLibrary(request); coordinator.changed({ kind: 'library' }); return { ...result, libraryRevision: store.libraryRevision() };
  });
  app.put('/api/library/:id', { bodyLimit: characterSaveRequestLimit }, async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const result = await saveLibrary(request, id); coordinator.changed({ kind: 'library' }); return { ...result, libraryRevision: store.libraryRevision() };
  });
  app.post('/api/library/contexts/import', { bodyLimit: librarySaveRequestLimit }, async request => {
    const { revision, data } = commands.contextPresetCommand.parse(request.body);
    const result = store.importContextPreset(revision, data);
    coordinator.changed({ kind: 'library' });
    return result;
  });
  app.post('/api/library/contexts/:id/impact', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const { revision, data } = commands.contextPresetCommand.parse(request.body);
    return { impact: store.contextPresetMemoryImpact(revision, id, data) };
  });
  async function previewPicture(bytes: Buffer, reply: FastifyReply) {
    const controller = new AbortController();
    const disconnected = () => { if (!reply.raw.writableEnded) controller.abort(); };
    reply.raw.once('close', disconnected);
    if (reply.raw.destroyed) disconnected();
    try { return pictureAnalysis(await pictures.process(bytes, undefined, controller.signal)); }
    finally { reply.raw.removeListener('close', disconnected); }
  }
  app.post('/api/pictures/preview', { bodyLimit: pictureBase64Limit + 1000 }, async (request, reply) => {
    const { base64 } = commands.picturePreviewCommand.parse(request.body);
    return previewPicture(pictureBytes(base64), reply);
  });
  app.get('/api/library/characters/:id/picture/:key/:kind', async (request, reply) => {
    const { id, key, kind } = z.object({ id: identity, key: z.string().uuid(), kind: z.enum(['thumbnail', 'preview', 'original']) }).parse(request.params);
    const image = store.pictures.resource(id, key, kind);
    reply.type(image.mime);
    if (kind === 'original') {
      const extension = image.mime === 'image/jpeg' ? 'jpg' : image.mime === 'image/webp' ? 'webp' : 'png';
      reply.header('Content-Disposition', `attachment; filename="original-picture.${extension}"`);
    } else {
      const etag = `"${key}-${kind}-${backups.persistence.epoch}"`;
      reply.header('Cache-Control', 'private, no-cache'); reply.header('ETag', etag);
      if (request.headers['if-none-match'] === etag) return reply.code(304).send();
    }
    return reply.send(image.bytes);
  });
  app.delete('/api/library/:id', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const input = z.object({ revision: revisionSchema, kind: libraryKindSchema }).strict().parse(request.body);
    requireExclusive(request.id);
    store.deleteLibrary(input.revision, input.kind, id, () => chatDefaults.status().settings); coordinator.changed({ kind: 'library' }); return { ok: true };
  });
  app.get('/api/library/:id/deletion', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const { kind, replacementId, deleteLorebookId, interfaceLocale } = libraryDeletionQuerySchema.parse(request.query);
    const choice = replacementId === undefined ? { mode: 'clear' as const } : { mode: 'replace' as const, replacementId };
    const review = store.reviewLibraryDeletion(kind, id, { ...choice, ...(deleteLorebookId && { deleteLorebookId }) },
      () => chatDefaults.status().settings, coordinator.hasActiveWork(), interfaceLocale);
    const move = presetBookmarkChange(kind, review);
    return move && operatorPermissions(request.raw) ? { ...review, bookmarkChange: { ...move, requires: 'settings' } } : review;
  });
  app.post('/api/library/:id/deletion', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const command = libraryDeletionCommandSchema.parse(request.body);
    const { result, affectedBranches } = store.commitLibraryDeletion(id, command, () => chatDefaults.status().settings, () => coordinator.hasActiveWork(),
      (kind, replacement, fingerprint) => {
        // Recheck the actual effect in the deletion transaction. The bookmark
        // can change after MCP checks the proposed command.
        const permissions = operatorPermissions(request.raw);
        if (permissions && !permissions.settings) throw new AppError(403, 'permission_denied', message('errors.operator_bookmark_permission'));
        chatDefaults.stageReplacement(kind, replacement, command.requestId, fingerprint);
      });
    chatDefaults.recoverReplacement(store);
    coordinator.changed({ kind: 'settings', setting: 'chat-defaults' });
    coordinator.changed({ kind: 'library' });
    for (const chatId of affectedBranches) coordinator.changed({ kind: 'chat', chatId, detail: 'state' });
    return result;
  });
  app.post('/api/library/builtin/:id/update', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const { revision, catalog, confirmModified } = commands.updateBuiltinCommand.parse(request.body);
    requireExclusive(request.id);
    store.applyBuiltinPresets(revision, catalog, { id, confirmModified });
    coordinator.changed({ kind: 'library' });
    return { ok: true };
  });
  app.post('/api/library/builtin/restore', async request => {
    const { revision, catalog } = commands.restoreBuiltinsCommand.parse(request.body);
    requireExclusive(request.id);
    store.applyBuiltinPresets(revision, catalog);
    coordinator.changed({ kind: 'library' });
    return { ok: true };
  });
  app.post('/api/library/default/restore', async request => {
    const { revision } = z.object({ revision: revisionSchema }).strict().parse(request.body);
    requireExclusive(request.id);
    store.applyBuiltinPresets(revision, builtinCatalogToken, { id: 'default', legacyReset: true });
    coordinator.changed({ kind: 'library' });
    return { ok: true };
  });
  app.post('/api/library/default-context/reset', async request => {
    const { revision } = z.object({ revision: revisionSchema, memoryImpactToken: memoryImpactTokenSchema.optional() }).strict().parse(request.body);
    requireExclusive(request.id);
    store.applyBuiltinPresets(revision, builtinCatalogToken, { id: 'default-context', legacyReset: true });
    coordinator.changed({ kind: 'library' }); return { ok: true };
  });
  async function importCharacterCard(input: z.infer<typeof commands.characterImportCommand>, parsed: ReturnType<typeof readCharacterCardFile> & { digest?: string }) {
    const requestId = input.requestId ?? randomUUID();
    const artwork = { mode: input.pictureMode ?? 'retain', digest: parsed.artwork ? parsed.digest ?? pictureDigest(parsed.artwork) : null };
    const replay = store.replayCard(requestId, parsed.value, input.tagPolicy ?? 'none', artwork);
    if (replay.found) return replay.result;
    // Metadata review and receipt lookup precede strict artwork validation.
    let prepared;
    if (artwork.mode === 'retain' && parsed.artwork) {
      store.previewCard(parsed.value);
      prepared = await pictures.process(parsed.artwork);
    }
    const result = store.importCard(input.revision, requestId, parsed.value, input.tagPolicy, artwork, prepared, parsed.diagnostics);
    coordinator.changed({ kind: 'library' }); return result;
  }
  async function handleCardUpload<T>(request: FastifyRequest, reply: FastifyReply, action: (card: Awaited<ReturnType<typeof readCharacterCardUpload>>) => Promise<T>) {
    try {
      return await withCardProcessing(async () => {
        const stream = z.instanceof(Readable).parse(request.body);
        const parsed = await readCharacterCardUpload(stream, request.headers['content-length'], uploadShutdown.signal);
        checkEpoch(request);
        return action(parsed);
      });
    } catch (error) {
      if (!request.raw.complete) reply.header('Connection', 'close');
      throw error;
    }
  }
  app.post('/api/library/import', { bodyLimit: pictureBase64Limit + 2000 }, async (request, reply) => {
    if (isBinaryUpload(request)) {
      const input = commands.binaryCardCommand.parse(request.query);
      return handleCardUpload(request, reply, parsed => {
        if (input.digest !== parsed.digest) throw new AppError(409, 'card_file_changed', message('errors.character_card_changed_since_review'));
        return importCharacterCard(input, parsed);
      });
    }
    const input = commands.characterImportCommand.extend({ kind: z.enum(['personas', 'characters']), base64: pictureBase64Schema }).strict().parse(request.body);
    if (input.kind === 'characters') return importCharacterCard(input, readCharacterCardFile(input.base64));
    const value = readCardFile(input.base64);
    const items = parseImport('card', () => importPersonas(value));
    const ids = store.importLibrary(input.revision, input.kind, items); coordinator.changed({ kind: 'library' }); return { ids };
  });
  async function reviewCharacterCard(parsed: ReturnType<typeof readCharacterCardFile>, reply: FastifyReply) {
    const review = store.previewCard(parsed.value, parsed.diagnostics);
    if (!parsed.artwork) return { ...review, picture: { status: 'none' } };
    try { return { ...review, picture: { status: 'ready', image: await previewPicture(parsed.artwork, reply) } }; }
    catch (error) {
      if (!(error instanceof AppError) || error.status !== 422) throw error;
      return { ...review, picture: { status: 'error', ...diagnosticMessage(error.localized ?? message('errors.picture_processing_failed_choose_another_picture')) } };
    }
  }
  app.post('/api/library/characters/preview', { bodyLimit: pictureBase64Limit + 1000 }, async (request, reply) => {
    if (isBinaryUpload(request)) return handleCardUpload(request, reply, async parsed => ({ ...await reviewCharacterCard(parsed, reply), digest: parsed.digest }));
    const { base64 } = commands.picturePreviewCommand.parse(request.body);
    return reviewCharacterCard(readCharacterCardFile(base64), reply);
  });
  app.post('/api/library/tags', async request => {
    const input = commands.tagNameCommand.parse(request.body);
    const id = store.tags.create(input.revision, input.name); coordinator.changed({ kind: 'library' });
    return { id, revision: store.libraryRevision() };
  });
  app.put('/api/library/tags/:id', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const input = commands.tagNameCommand.parse(request.body);
    store.tags.rename(input.revision, id, input.name); coordinator.changed({ kind: 'library' }); return { revision: store.libraryRevision() };
  });
  app.post('/api/library/tags/delete', async request => {
    const { revision, tagIds } = commands.deleteTagsCommand.parse(request.body);
    store.tags.deleteMany(revision, tagIds); coordinator.changed({ kind: 'library' });
    return { revision: store.libraryRevision() };
  });
  app.delete('/api/library/tags/:id', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const { revision } = z.object({ revision: revisionSchema }).strict().parse(request.body);
    store.tags.delete(revision, id); coordinator.changed({ kind: 'library' }); return { revision: store.libraryRevision() };
  });
  app.put('/api/library/characters/:id/tags', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const input = commands.setTagsCommand.parse(request.body);
    store.tags.setAssignments(input.revision, id, input.tagIds); coordinator.changed({ kind: 'library' }); return { ok: true };
  });
  app.get('/api/library/characters/:id/tags/preview', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    return { revision: store.libraryRevision(), tags: store.tags.embeddedReview(id) };
  });
  app.post('/api/library/characters/:id/tags/apply', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const input = commands.applyTagsCommand.parse(request.body);
    const tags = store.tags.applyEmbedded(input.revision, id, input.tagPolicy); coordinator.changed({ kind: 'library' });
    return { tags, revision: store.libraryRevision() };
  });
  app.get('/api/library/connections/:id/cache-statistics', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    return cacheStatistics(store, id);
  });
  app.post('/api/library/connections/:id/cache-statistics/reset', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const { token } = resetCacheStatisticsSchema.parse(request.body);
    const statistics = resetCacheStatistics(store, id, token, () => coordinator.hasActiveWork());
    coordinator.changed({ kind: 'library' });
    return statistics;
  });
  app.post('/api/library/connections/:id/export', async (request, reply) => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const { password, includeApiKey } = connectionExportSchema.parse(request.body);
    if (includeApiKey) requireDesktop(request);
    const connection = store.connection(id);
    const bytes = await exportConnection(connection, includeApiKey && !connection.chatgptAccountId ? store.connectionApiKey(id) : undefined, password);
    if (request.headers.accept === 'application/json') {
      const filename = `${connection.name.replace(/[^a-z0-9_-]/gi, '_')}.oreconnection`;
      return downloads.add(owner(request.cookies.session), filename, { bytes }, includeApiKey ? 'desktop' : 'session');
    }
    return reply.type('application/octet-stream')
      .header('Content-Disposition', 'attachment; filename="ORE-connection.oreconnection"').send(bytes);
  });
  app.post('/api/library/connections/import', async request => {
    const input = connectionImportSchema.parse(request.body);
    const profile = await importConnection(input.base64, input.password);
    const id = store.saveLibrary(input.revision, 'connections', profile.connection, undefined, profile.apiKey);
    coordinator.changed({ kind: 'library' });
    return { id };
  });
  app.post('/api/library/connections/:id/duplicate', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const { revision } = z.object({ revision: revisionSchema }).strict().parse(request.body);
    const copied = store.duplicateConnection(revision, id);
    coordinator.changed({ kind: 'library' });
    return { id: copied };
  });
  app.post('/api/library/characters/:id/duplicate', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const { revision } = z.object({ revision: revisionSchema }).strict().parse(request.body);
    const copied = store.duplicateCharacter(revision, id); coordinator.changed({ kind: 'library' }); return { id: copied };
  });
  app.post('/api/library/lorebooks/preview', { bodyLimit: 5_100_000 }, async request => {
    const { value } = commands.lorebookPreviewCommand.parse(request.body);
    return parseImport('lorebook', () => importLorebook(value, randomUUID));
  });
  app.post('/api/library/lorebooks/import', { bodyLimit: 5_100_000 }, async request => {
    const input = commands.lorebookImportCommand.parse(request.body);
    const result = store.importBook(input.revision, input.requestId, input.value); coordinator.changed({ kind: 'library' }); return result;
  });
  app.get('/api/library/characters/:id/extract', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    return store.previewExtraction(id);
  });
  app.post('/api/library/characters/:id/extract', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const input = z.object({ revision: revisionSchema, requestId: z.string().uuid() }).strict().parse(request.body);
    const result = store.extractBook(input.revision, input.requestId, id); coordinator.changed({ kind: 'library' }); return result;
  });
  app.get('/api/library/:kind/:id/export', async request => {
    const { kind, id } = z.object({ kind: exportKind, id: identity }).parse(request.params);
    const { review } = exportQuery.parse(request.query);
    return libraryExport(store.libraries(), kind, id, review);
  });
  function newChatSettings({ interfaceLocale, ...input }: z.infer<typeof createChatSchema>) {
    const defaults = store.newChatDefaults(chatDefaults.status().settings, interfaceLocale);
    const promptId = input.promptId ?? defaults.promptId;
    if (!promptId) throw new AppError(409, 'new_chat_prompt_required', message('new_chat.prompt_required'));
    return {
      ...input,
      targetInputTokens: input.targetInputTokens ?? defaults.targetInputTokens,
      memoryMode: input.memoryMode ?? (defaults.memoryMode === 'target' ? undefined : defaults.memoryMode),
      cacheInputLimit: input.cacheInputLimit ?? (input.memoryMode === undefined ? defaults.cacheInputLimit : undefined),
      promptId,
      connectionId: input.connectionId === undefined ? defaults.connectionId : input.connectionId,
      contextPresetId: input.contextPresetId === undefined ? defaults.contextPresetId : input.contextPresetId,
    };
  }
  app.post('/api/chats', async request => {
    if (operatorPermissions(request.raw)) {
      const { requestId, ...input } = commands.operatorCreateChat.parse(request.body);
      const { created, result } = store.operatorRequests.createChat(requestId, input, () => newChatSettings(input));
      if (created) coordinator.changed({ kind: 'chat', chatId: result.id, detail: 'state' });
      return { ...result, chatId: result.id, requestId };
    }
    const settings = newChatSettings(createChatSchema.parse(request.body));
    const id = store.createChat(settings);
    coordinator.changed({ kind: 'chat', chatId: id, detail: 'state' });
    return { id, connectionId: settings.connectionId };
  });
  app.get('/api/chats/:chatId/regeneration-draft', async request => store.regenerationDrafts.read(chatId(request.params)));
  app.put('/api/chats/:chatId/regeneration-draft', async request => {
    const id = chatId(request.params);
    const { draft, changed } = store.regenerationDrafts.save(id, regenerationDraftSaveSchema.parse(request.body));
    if (changed) coordinator.changed({ kind: 'regeneration-draft', chatId: id, revision: draft.revision });
    return draft;
  });
  app.get('/api/chats/:chatId/draft', async request => store.drafts.read(chatId(request.params)));
  app.put('/api/chats/:chatId/draft', async (request, reply) => {
    const id = chatId(request.params);
    const replacement = isOperatorRequest(request.raw, '/api/chats/:chatId/draft');
    const input = composerDraftSaveSchema.parse(request.body);
    const { draft, changed, suggestionDismissed } = store.saveComposerDraft(id, input, replacement ? 'replace' : 'autosave');
    if (changed) coordinator.changed({ kind: 'draft', chatId: id, revision: draft.revision });
    if (suggestionDismissed) coordinator.changed({ kind: 'chat', chatId: id, detail: 'state' });
    if (replacement) {
      const matches = sameComposerEdit(draft.edit, input.edit) && draft.text === input.text;
      if (!matches) return reply.code(409).send({ code: 'draft_superseded', outcome: 'superseded', revision: draft.revision,
        chatId: id, ...diagnosticMessage(message('impersonate.draft_changed')) });
      return { revision: draft.revision, outcome: changed ? 'applied' : 'already_saved' };
    }
    return draft;
  });
  app.post('/api/chats/import', { bodyLimit: transcriptRequestLimit }, async request => {
    const input = importChatSchema.parse(request.body);
    const { title, characterId, personaId, interfaceLocale } = input;
    const result = store.importChat(input, () => newChatSettings({ title, characterId, personaId, interfaceLocale }));
    if (result.created) coordinator.changed({ kind: 'library' });
    return { id: result.id };
  });
  app.post('/api/chat-groups/:groupId/branches/import', { bodyLimit: transcriptRequestLimit }, async request => {
    const { groupId } = z.object({ groupId: identity }).parse(request.params);
    const result = store.importBranch(groupId, importBranchSchema.parse(request.body));
    if (result.created) coordinator.changed({ kind: 'library' });
    return { id: result.id };
  });
  app.put('/api/chats/:chatId/selections', async request => {
    const input = commands.selectionCommand.parse(request.body);
    store.updateChat(input.revision, chatId(request.params), input.settings, input.memoryImpactToken); coordinator.changed({ kind: 'library' }); return mutationSnapshot(request);
  });
  app.post('/api/chats/:chatId/settings/memory-impact', async request => {
    const input = commands.selectionImpactCommand.parse(request.body);
    return { impact: store.contextSelectionMemoryImpact(input.revision, chatId(request.params), input.contextPresetId) };
  });
  app.post('/api/chats/:chatId/prompt-diagnostics', async request => {
    const input = commands.promptDiagnosticsCommand.parse(request.body);
    const id = chatId(request.params);
    store.checkRevision(input.revision, id);
    return promptDiagnostics(store.promptSources(id, input.settings), { authorNote: store.authorNote(id).settings }, store.pinCount(id) > 0);
  });
  app.post('/api/chats/:chatId/turns/:id/guidance', async (request, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    return reply.code(202).send(coordinator.guidance.editTurn(chatId(request.params), id, 'assistant', turnEditCommandSchema.parse(request.body)));
  });
  app.post('/api/chats/:chatId/guidance/:id/cancel', async request => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    coordinator.guidance.cancel(chatId(request.params), id);
    return { ok: true };
  });
  app.post('/api/chats/:chatId/guidance/:id/dismiss', async request => {
    const branch = chatId(request.params);
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    if (store.guidance.dismissUpdate(branch, id)) coordinator.changed({ kind: 'chat', chatId: branch, detail: 'state' });
    return { ok: true };
  });
  app.get('/api/chats/:chatId/guidance/versions', async request => {
    const { before } = commands.guidanceHistoryQuery.parse(request.query);
    return store.guidance.history(chatId(request.params), before);
  });
  const guideVersionParams = z.object({ version: z.coerce.number().int().nonnegative() });
  app.get('/api/chats/:chatId/guidance/versions/:version', async request =>
    store.guidance.compare(chatId(request.params), guideVersionParams.parse(request.params).version));
  app.post('/api/chats/:chatId/guidance/versions/:version/restore', async request => {
    const id = chatId(request.params);
    const { revision } = z.strictObject({ revision: revisionSchema }).parse(request.body);
    const result = store.guidance.restore(id, revision, guideVersionParams.parse(request.params).version);
    coordinator.changed({ kind: 'chat', chatId: id, detail: 'state' });
    return result;
  });
  app.get('/api/chats/:chatId/author-note', async request => store.authorNote(chatId(request.params)));
  app.put('/api/chats/:chatId/author-note', async request => {
    const input = authorNoteStatusSchema.extend({ session: z.uuid().optional() }).parse(request.body);
    const result = store.saveAuthorNote(chatId(request.params), input, input.session);
    coordinator.changed({ kind: 'chat', chatId: chatId(request.params), detail: 'state' });
    return result;
  });
  app.post('/api/chats/:chatId/deletion-impact', async request => {
    const input = commands.chatDeletionReview.parse(request.body);
    return storyDeletionImpact(store.reviewChatDeletion(chatId(request.params), input));
  });
  app.delete('/api/chats/:chatId', async request => {
    const operator = operatorPermissions(request.raw);
    const { revision, branches, token } = (operator ? commands.chatDeletionCommand : commands.browserDeleteChat).parse(request.body);
    const result = store.deleteChat(revision, chatId(request.params), branches, token);
    coordinator.changed({ kind: 'library' });
    return operator ? { ok: true, ...result } : { ok: true };
  });
  app.post('/api/chats/:chatId/branches', async request => {
    const sourceId = chatId(request.params);
    const input = copyBranchSchema.parse(request.body);
    const existing = store.copiedBranch(sourceId, input);
    if (existing) return { id: existing };
    const source = store.forkSource(sourceId, input);
    const { snapshot } = source;
    let state = snapshot.context;
    if (source.earlier && snapshot.connection && snapshot.context.preset && hasPromptMarker(snapshot.sources.prompt, 'summary')) {
      try {
        const loreResolution = await resolveRequestLore(snapshot, coordinator.loreRegex);
        state = { ...snapshot.context, ...refreshContext({ ...snapshot, loreResolution }, { allowOverflowFallback: true }).state };
      } catch (error) {
        // A saved-state planning conflict can be resolved later in Memory.
        // Preserve the valid fork prefix and its saved dependencies.
        if (!(error instanceof AppError) || error.status !== 422 || error.code === 'invalid_context') throw error;
      }
    }
    const id = store.commitBranch(sourceId, input, source, state);
    coordinator.changed({ kind: 'library' });
    return { id };
  });
  app.patch('/api/chats/:chatId/branch', async request => {
    const input = renameBranchSchema.parse(request.body);
    store.renameBranch(chatId(request.params), input.revision, input.name);
    coordinator.changed({ kind: 'library' });
    return { ok: true };
  });
  app.post('/api/chats/:chatId/branch/deletion-impact', async request => {
    const { revision } = commands.revisionCommand.parse(request.body);
    return storyDeletionImpact(store.reviewBranchDeletion(chatId(request.params), revision));
  });
  app.delete('/api/chats/:chatId/branch', async request => {
    const schema = operatorPermissions(request.raw) ? commands.branchDeletionCommand : commands.browserDeleteBranch;
    const { revision, token } = schema.parse(request.body);
    const id = store.deleteBranch(chatId(request.params), revision, token);
    coordinator.changed({ kind: 'library' });
    return { id };
  });
  app.post('/api/chats/:chatId/export', async request => {
    const { revision } = z.object({ revision: revisionSchema }).strict().parse(request.body);
    const file = backups.exportTranscript(chatId(request.params), revision);
    return downloads.add(owner(request.cookies.session), file.filename, file.source);
  });
  function readStory(id: string, query: unknown) {
    const snapshot = storyReader.read(id, transcriptQuerySchema.parse(query));
    const live = (generation: NonNullable<typeof snapshot.latestGeneration>) => generation.status === 'running'
      ? { ...generation, ...coordinator.liveGeneration(generation.id) }
      : generation;
    const preparation = snapshot.preparation?.status === 'running'
      ? { ...snapshot.preparation, ...coordinator.context.liveProgress(snapshot.preparation.id) }
      : snapshot.preparation;
    return { ...snapshot, preparation, latestGeneration: snapshot.latestGeneration ? live(snapshot.latestGeneration) : null,
      page: { ...snapshot.page, generations: snapshot.page.generations.map(generation => live(generation)) } };
  }
  app.get('/api/chats/:chatId/story', async request => readStory(chatId(request.params), request.query));
  app.post('/api/chats/:chatId/search', async (request, reply) => {
    const id = chatId(request.params);
    const query = branchSearchQuerySchema.parse(request.body);
    if (!query.regex || !query.query) return searchBranch(store.sqlite, id, query);
    const controller = new AbortController();
    const disconnected = () => { if (!reply.raw.writableEnded) controller.abort(); };
    reply.raw.once('close', disconnected);
    if (reply.raw.destroyed) disconnected();
    try {
      const result = await regexSearch.read(store.sqlite, id, query, controller.signal);
      store.checkRevision(result.revision, id);
      return result;
    } finally { reply.raw.removeListener('close', disconnected); }
  });
  app.get('/api/chats/:chatId/suggestions/:sessionId', async request => {
    const { sessionId } = z.object({ sessionId: z.string().uuid() }).parse(request.params);
    const { selected, version } = commands.suggestionQuery.parse(request.query);
    return storyReader.suggestion(chatId(request.params), sessionId, version ?? selected);
  });
  app.post('/api/chats/:chatId/suggestions/:attemptId/dismiss', async request => {
    const id = chatId(request.params);
    const { attemptId } = z.object({ attemptId: z.string().uuid() }).parse(request.params);
    const dismissed = store.dismissSuggestion(id, attemptId);
    if (dismissed) coordinator.changed({ kind: 'chat', chatId: id, detail: 'state' });
    return { dismissed };
  });
  app.get('/api/chats/:chatId/pins', async request => storyReader.pins(chatId(request.params)));
  app.post(turnPicturesRoute, async (request, reply) => {
    const branch = chatId(request.params);
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    try {
      const result = await turnUploads.save(store, branch, id, request.query, request.body, request.headers['content-length']);
      coordinator.changed({ kind: 'chat', chatId: branch, detail: 'state' });
      return result;
    } catch (error) {
      if (!request.raw.complete) reply.header('Connection', 'close');
      throw error;
    }
  });
  app.get(turnPicturesRoute, async request => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    return { pictures: store.turnPictures.list(chatId(request.params), id) };
  });
  app.get(turnPicturesRoute + '/:key', async (request, reply) => {
    const { id, key } = z.object({ id: z.uuid(), key: z.uuid() }).parse(request.params);
    const { variantId } = turnPictureQuery.parse(request.query);
    const preview = store.turnPictures.preview(chatId(request.params), id, variantId ?? null, key);
    const etag = `"${key}-preview-${backups.persistence.epoch}"`;
    reply.type('image/png').header('Cache-Control', 'private, no-cache').header('ETag', etag);
    if (request.headers['if-none-match'] === etag) return reply.code(304).send();
    return reply.send(preview);
  });
  app.put('/api/chats/:chatId/turns/:id/pin', async request => {
    const branch = chatId(request.params);
    const { id } = z.object({ id: identity }).parse(request.params);
    const { revision, pinned } = turnPinSchema.parse(request.body);
    const savedRevision = store.setTurnPin(branch, id, revision, pinned);
    if (savedRevision !== revision) coordinator.changed({ kind: 'chat', chatId: branch, detail: 'state' });
    return { revision: savedRevision, pinned };
  });
  app.get('/api/chats/:chatId/turns/:id/source', async request => {
    const { id } = z.object({ id: identity }).parse(request.params);
    const { revision } = z.object({ revision: z.coerce.number().pipe(revisionSchema) }).strict().parse(request.query);
    return storyReader.sourceText(chatId(request.params), id, revision);
  });
  app.get('/api/chats/:chatId/tools', async (request): Promise<ChatToolsSnapshot | MemorySnapshot> => {
    const id = chatId(request.params);
    const { detail } = z.object({ detail: z.literal('memory').optional() }).parse(request.query);
    if (detail === 'memory') {
      const { revision, settings, sources } = store.chatHeader(id);
      return { id, revision, settings, generating: store.generationRunning(id),
        context: store.contexts.snapshot(id, settings.contextPresetId ?? null),
        summariesEnabled: hasPromptMarker(sources.prompt, 'summary'), turnSources: store.readTurnSources(id) };
    }
    const { loreState: _state, loreResolution: _resolution, ...snapshot } = store.engineSnapshot(id);
    return { ...snapshot, sources: { ...snapshot.sources, lorebook: undefined },
      promptDiagnostics: promptDiagnostics(snapshot.sources, snapshot.settings, snapshot.turns.some(turn => turn.pinned)),
      generating: store.generationRunning(snapshot.id) };
  });
  app.get('/api/chats/:chatId/generations', async request => {
    const id = chatId(request.params);
    const input = generationPageSchema.parse(request.query);
    return input.page === undefined ? store.generationPage(id, input) : store.numberedGenerationPage(id, { ...input, page: input.page });
  });
  app.get('/api/chats/:chatId/requests', async request => {
    const chat = chatId(request.params);
    return store.requestHistory(chat, inspectorHistoryQuery.parse(request.query));
  });
  app.get('/api/chats/:chatId/requests/:source/:id', async request => {
    const { source, id } = z.object({ source: inspectorSourceSchema, id: generationIdentitySchema }).parse(request.params);
    const saved = inspectedRequest(store.sqlite, chatId(request.params), source, id);
    if (!saved) throw new AppError(404, 'request_not_found', message('errors.saved_response_request_not_found'));
    return { ...saved, request: withRequestMessageTokens(saved.request) };
  });
  app.get('/api/chats/:chatId/context/jobs/:id/frames', async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return store.contexts.history(chatId(request.params), id);
  });
  app.get('/api/chats/:chatId/context/plan', async request => {
    const snapshot = store.engineSnapshot(chatId(request.params));
    const loreResolution = await resolveRequestLore(snapshot, coordinator.loreRegex);
    store.checkRevision(snapshot.revision, snapshot.id);
    const resolved = { ...snapshot, loreResolution };
    const checkpoint = contextPlan(resolved);
    if (!resolved.context.preset || !hasPromptMarker(resolved.sources.prompt, 'summary')
      || resolved.context.jobs.some(job => job.mode === 'prepare' && job.status === 'running')) return checkpoint;
    const cacheForecast = coordinator.context.forecast(resolved);
    const frame = inspectPreparation(resolved, cacheForecast?.chosen);
    const { inputTokens, next, ready, blocked, blockedMessage } = frame.plan;
    return { ...checkpoint, cacheForecast, preparation: { inputTokens, next, ready, blocked, blockedMessage, selectionChanged: replayChangesSelection(frame, resolved.context) } };
  });
  app.get('/api/chats/:chatId/generations/:id/request', async request => {
    const { id } = z.object({ id: generationIdentitySchema }).parse(request.params);
    const generation = store.generation(id);
    if (!generation || generation.chatId !== chatId(request.params)) throw new AppError(404, 'generation_not_found', message("errors.saved_response_request_not_found"));
    return generation.request ? withRequestMessageTokens(generation.request) : null;
  });
  const responseParams = z.object({ source: inspectorSourceSchema.default('generation'), id: generationIdentitySchema });
  function readResponse(params: unknown) {
    const { source, id } = responseParams.parse(params);
    const chat = chatId(params);
    const saved = inspectedResponse(store.sqlite, chat, source, id);
    if (!saved) throw new AppError(404, 'request_not_found', message('errors.saved_response_request_not_found'));
    const response = saved.value ? savedResponseSchema.parse(JSON.parse(saved.value)) : captureResponse(saved.text ?? '', store.apiKey(chat));
    return { ...response, reasoningAvailable: Boolean(saved.reasoningAvailable) };
  }
  app.get('/api/chats/:chatId/generations/:id/response', async request => readResponse(request.params));
  app.get('/api/chats/:chatId/requests/:source/:id/response', async request => readResponse(request.params));
  app.get('/api/chats/:chatId/requests/:source/:id/reasoning', async request => {
    const { source, id } = responseParams.parse(request.params);
    const text = inspectedReasoning(store.sqlite, chatId(request.params), source, id);
    if (text == null) throw new AppError(404, 'request_not_found', message('errors.response_reasoning_not_found'));
    return { text };
  });
  app.get('/api/chats/:chatId/generations/:id/reasoning', async request => {
    const { id } = z.object({ id: generationIdentitySchema }).parse(request.params);
    const generation = store.generation(id);
    if (!generation || generation.chatId !== chatId(request.params)) throw new AppError(404, 'generation_not_found', message("errors.response_reasoning_not_found"));
    return { text: generation.status === 'running' ? coordinator.reasoningText(id) : generation.reasoningText };
  });
  app.post('/api/chats/:chatId/context/prepare', async (request, reply) => {
    const input = commands.prepareCommand.parse(request.body);
    return reply.code(202).send(await coordinator.context.startResolved(chatId(request.params), input.revision, input.requestId, input.mode, input.retry));
  });
  app.post('/api/chats/:chatId/context/clear', async request => {
    const { revision, token } = operatorPermissions(request.raw) ? commands.clearMemoryCommand.parse(request.body)
      : { ...commands.revisionCommand.parse(request.body), token: undefined };
    store.contexts.clearMemory(chatId(request.params), revision, token);
    coordinator.changed({ kind: 'chat', chatId: chatId(request.params), detail: 'state' }); return { ok: true };
  });
  app.post('/api/chats/:chatId/context/summaries/export', async request => {
    const { revision, format } = commands.exportSummariesCommand.parse(request.body);
    const id = chatId(request.params);
    const exported = format === 'text' ? store.contexts.exportSummaryText(id, revision) : store.contexts.exportSummaries(id, revision);
    const bytes = Buffer.from('text' in exported ? exported.text : `${JSON.stringify(exported.file, null, 2)}\n`);
    if (bytes.length > summaryFileBytes) throw new AppError(413, 'summary_file_too_large', message('summary_file.too_large'));
    const filename = portableDownloadFilename(exported.branchName ?? 'Main', format === 'text' ? '-summaries.txt' : '-summaries.json');
    return downloads.add(owner(request.cookies.session), filename, { bytes });
  });
  app.post('/api/chats/:chatId/context/summaries/import', { bodyLimit: summaryUploadBytes }, async request => {
    const { revision, file, token } = summaryImportCommandSchema.parse(request.body);
    const parsed = summaryFileSchema.safeParse(file);
    if (!parsed.success) throw new AppError(422, 'invalid_summary_file', message('summary_file.invalid_file'));
    const id = chatId(request.params);
    const result = store.contexts.importSummaries(id, revision, parsed.data, token);
    if (token !== undefined) coordinator.changed({ kind: 'chat', chatId: id, detail: 'state' });
    return result;
  });
  app.post('/api/chats/:chatId/context/refusals', async request => {
    const input: z.infer<typeof commands.refusalCommand> & { token?: string } = operatorPermissions(request.raw) ? commands.operatorRefusalCommand.parse(request.body)
      : commands.refusalCommand.parse(request.body);
    const result = store.contexts.resolveRefusals(chatId(request.params), input.revision, input.filterVersion, input.summaries, input.action, input.token);
    coordinator.changed({ kind: 'chat', chatId: chatId(request.params), detail: 'state' }); return result;
  });
  app.post('/api/chats/:chatId/context/refresh', async request => {
    const input = z.object({ revision: revisionSchema, requestId: z.string().uuid() }).strict().parse(request.body);
    const existing = store.contexts.commandJob(chatId(request.params), input.requestId, 'refresh');
    if (existing?.refresh) return { jobId: existing.id, report: existing.refresh };
    throw new AppError(410, 'refresh_retired', message('memory.refresh_retired'));
  });
  app.get('/api/chats/:chatId/context/summaries/:id/versions/:revision/token-count', async (request): Promise<SummaryTokenCount> => {
    const ref = z.object({
      id: z.string().uuid(),
      revision: z.string().regex(/^\d+$/).transform(Number).pipe(revisionSchema),
    }).parse(request.params);
    return { tokens: countText(store.contexts.approvedSummaryText(chatId(request.params), ref)) };
  });
  app.delete('/api/chats/:chatId/context/summaries/:id', async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { revision, summaryRevision, token } = operatorPermissions(request.raw) ? commands.deleteSummaryCommand.parse(request.body)
      : { ...commands.summaryCommand.parse(request.body), token: undefined };
    const result = store.contexts.deleteSummary(chatId(request.params), revision, { id, revision: summaryRevision }, token);
    coordinator.changed({ kind: 'chat', chatId: chatId(request.params), detail: 'state' }); return result;
  });
  app.patch('/api/chats/:chatId/context/summaries/:id', { bodyLimit: 1_100_000 }, async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = commands.editSummaryCommand.parse(request.body);
    const ref = store.contexts.editSummary(chatId(request.params), input.revision, { id, revision: input.summaryRevision }, input.text);
    coordinator.changed({ kind: 'chat', chatId: chatId(request.params), detail: 'state' }); return ref;
  });
  app.get('/api/context/jobs/:id', async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return store.contexts.details(id);
  });
  app.get('/api/context/jobs/:id/progress', async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return coordinator.context.progress(id);
  });
  app.get('/api/context/jobs/:id/deletion', async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return coordinator.context.deletionPreview(id);
  });
  app.post('/api/context/jobs/:id/deletion', async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const { token } = commands.jobDeletionCommand.parse(request.body);
    coordinator.context.confirmDeletion(id, token);
    return { ok: true };
  });
  app.post('/api/context/jobs/:id/cancel', async request => {
    z.object({}).strict().parse(request.body);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    coordinator.context.cancel(id); return { ok: true };
  });
  app.post('/api/context/jobs/:id/review', async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = z.object({ revision: revisionSchema, accept: z.boolean(), text: z.string().max(1_000_000).optional() }).strict().parse(request.body);
    store.contexts.review(id, input.revision, input.accept, input.text); coordinator.changed({ kind: 'chat', chatId: store.contexts.job(id).chatId, detail: 'state' }); return { ok: true };
  });
  app.post('/api/context/jobs/:id/repair', { bodyLimit: 1_100_000 }, async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = commands.repairCommand.parse(request.body);
    return coordinator.context.repairActionResolved(id, input.revision, input.requestId, input.action, input.text);
  });
  for (const prefix of ['/api', '/api/chats/:chatId']) {
    app.get(prefix + (prefix === '/api' ? '/chat' : ''), async request => publicSnapshot(chatId(request.params)));
    app.put(prefix + '/settings', async request => {
      const input = saveSettingsSchema.extend({ memoryImpactToken: memoryImpactTokenSchema.optional() }).parse(request.body);
      store.saveSettings(input.revision, input.connection, input.settings, input.apiKey, chatId(request.params), input.memoryImpactToken);
      coordinator.changed({ kind: 'library' }); return mutationSnapshot(request);
    });
    app.post(prefix + '/preview', async (request, reply) => {
      const input = previewCommand.parse(request.body);
      const controller = new AbortController();
      const disconnect = () => controller.abort();
      request.raw.once('aborted', disconnect); reply.raw.once('close', disconnect);
      try {
        const assembled = await previewStory(store, coordinator, chatId(request.params), input, controller.signal, input.detail === 'full');
        return input.detail === 'full' ? assembled : requestEstimate(assembled);
      } finally { request.raw.removeListener('aborted', disconnect); reply.raw.removeListener('close', disconnect); }
    });
    app.post(prefix + '/turns', async (request, reply) => {
      const input = submissionSchema.extend({ includeStory: z.boolean().optional() }).parse(request.body);
      const id = chatId(request.params);
      const accepted = coordinator.start(input.revision, input.requestId, input.text, id, input.draft, input.dismissSuggestionId);
      return reply.code(202).send(input.includeStory ? { ...accepted, story: readStory(id, {}) } : accepted);
    });
    app.post(prefix + '/impersonate', async (request, reply) => {
      const input = impersonateSchema.parse(request.body);
      return reply.code(202).send(coordinator.impersonate(input.revision, input.requestId, chatId(request.params), input.sessionId, input.draft));
    });
    app.post(prefix + '/opening', async (request, reply) => {
      const input = retrySchema.parse(request.body);
      return reply.code(202).send(coordinator.generateOpening(input.revision, input.requestId, chatId(request.params)));
    });
    app.post(prefix + '/retry', async (request, reply) => {
      const input = retrySchema.parse(request.body);
      return reply.code(202).send(coordinator.start(input.revision, input.requestId, undefined, chatId(request.params)));
    });
    app.post(prefix + '/turns/:id/regenerate', async (request, reply) => {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
      const { revision, requestId, ...options } = regenerateSchema.parse(request.body);
      return reply.code(202).send(coordinator.regenerate(revision, requestId, id, chatId(request.params), options));
    });
    app.post(prefix + '/turns/:id/continue', async (request, reply) => {
      const { id } = z.object({ id: identity }).parse(request.params);
      const input = retrySchema.parse(request.body);
      return reply.code(202).send(coordinator.continueResponse(input.revision, input.requestId, id, chatId(request.params)));
    });
    app.post(prefix + '/turns/:id/variants', async request => {
      const branch = chatId(request.params);
      const { id } = z.object({ id: z.uuid() }).parse(request.params);
      const result = store.writeManual(branch, { ...manualVariantSchema.parse(request.body), turnId: id });
      coordinator.changed({ kind: 'chat', chatId: branch, detail: 'state' });
      return result;
    });
    app.post(prefix + '/manual-turns', { bodyLimit: 1_300_000 }, async request => {
      const branch = chatId(request.params);
      const result = store.writeManual(branch, manualTurnSchema.parse(request.body));
      coordinator.changed({ kind: 'chat', chatId: branch, detail: 'state' });
      return result;
    });
    app.post(prefix + '/turns/:id/variants/:variantId/select', async request => {
      const { id, variantId } = z.object({ id: z.string().uuid(), variantId: z.string().min(1).max(100) }).parse(request.params);
      const { revision } = z.object({ revision: revisionSchema }).strict().parse(request.body);
      store.selectVariant(revision, id, variantId, chatId(request.params));
      coordinator.changed({ kind: 'chat', chatId: chatId(request.params), detail: 'state' });
      return mutationSnapshot(request);
    });
    app.patch(prefix + '/turns/:id/:part', async request => {
      const { id, part } = z.object({ id: z.uuid(), part: editedPartSchema }).parse(request.params);
      const { storyWindow, ...input } = turnEditCommandSchema.partial({ requestId: true })
        .extend({ storyWindow: storyWindowSchema.optional() }).parse(request.body);
      const branch = chatId(request.params);
      const permissions = operatorPermissions(request.raw);
      const requestId = input.requestId ?? randomUUID();
      const result = coordinator.guidance.editTurn(branch, id, part, { ...input, requestId }, permissions?.api, permissions?.delete);
      if (permissions) return { ok: true, ...result, ...store.guidance.editReceipt(branch, requestId) };
      if (storyWindow) {
        try { return readStory(branch, storyWindow); }
        catch (error) {
          // A replay can succeed after the original window's first turn was removed.
          if (!(error instanceof AppError) || error.code !== 'transcript_changed') throw error;
          return readStory(branch, { knownDraftRevision: storyWindow.knownDraftRevision });
        }
      }
      return mutationSnapshot(request);
    });
    app.post(prefix + '/turns/:id/deletion-impact', async request => {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
      const { revision } = z.object({ revision: revisionSchema }).strict().parse(request.body);
      return { impact: store.turnDeletionMemoryImpact(revision, id, chatId(request.params)) };
    });
    app.delete(prefix + '/turns/:id', async request => {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
      const { revision, memoryImpactToken } = commands.turnDeletionCommand.parse(request.body);
      store.deleteTurn(revision, id, chatId(request.params), memoryImpactToken); coordinator.changed({ kind: 'chat', chatId: chatId(request.params), detail: 'state' }); return mutationSnapshot(request);
    });
  }
  app.post('/api/generations/:id/cancel', async request => {
    z.object({}).strict().parse(request.body);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    coordinator.cancel(id); return { ok: true };
  });
  app.get('/api/events', (request, reply) => {
    sendRenewedSession(request, reply);
    const cookieHeader = reply.getHeader('Set-Cookie');
    if (cookieHeader) reply.raw.setHeader('Set-Cookie', cookieHeader);
    reply.hijack();
    reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const write = (frame: string) => {
      if (reply.raw.destroyed || reply.raw.writableEnded) return;
      if (!auth.authenticated(request.cookies.session)) { reply.raw.end(); return; }
      reply.raw.write(frame);
    };
    const changed = (change: Change = { kind: 'all' }) => write(`data: ${JSON.stringify(change)}\n\n`);
    const shutdown = () => reply.raw.end();
    const unsubscribeLauncher = launcherUpdates?.subscribe(
      update => write(`event: launcher-update\ndata: ${JSON.stringify(update)}\n\n`));
    // A named event proves liveness without triggering a data refresh.
    const ping = setInterval(() => write('event: heartbeat\ndata: {}\n\n'), eventHeartbeatMs);
    coordinator.events.on('changed', changed);
    coordinator.events.on('shutdown', shutdown);
    reply.raw.on('close', () => {
      clearInterval(ping);
      unsubscribeLauncher?.();
      coordinator.events.off('changed', changed);
      coordinator.events.off('shutdown', shutdown);
    });
    write(': connected\n\n');
  });
  // Keep the API namespace protected even when only the static wildcard or
  // the single-page app fallback would otherwise match.
  app.all('/api/*', async (_request, reply) => reply.code(404).send({ message: 'Not found.' }));
  if (options.staticDirectory && existsSync(options.staticDirectory)) {
    const index = readFileSync(join(options.staticDirectory, 'index.html'), 'utf8');
    // Authorize only the fixed first-paint script shipped in the client document.
    const startupScript = /<script id="story-startup-layout">([\s\S]*?)<\/script>/.exec(index)?.[1];
    const startupScriptHash = startupScript && createHash('sha256').update(startupScript.replace(/\r\n?/g, '\n')).digest('base64');
    const defaultFavicon = faviconLinks('dark');
    const defaultInstall = installIconLinks('dark');
    const sendIndex = (request: FastifyRequest, reply: FastifyReply) => {
      const nonce = randomBytes(24).toString('base64');
      reply.header('Content-Security-Policy', contentSecurityPolicy(nonce, startupScriptHash));
      reply.header('Cache-Control', 'no-store');
      // Appearance failure must not prevent login or recovery; the authenticated read reports it.
      let settings = defaultAppearance;
      try {
        settings = appearance.status().settings;
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
      }
      // Browsers can select the icons before client code applies appearance settings.
      const favicon = faviconLinks(settings.theme);
      const install = installIconLinks(settings.appIconTheme ?? settings.theme);
      const speakerLayout = !settings.showSpeakerNames && auth.authenticated(request.cookies.session)
        ? ' data-hide-story-speaker-names' : '';
      const document = index
        .replace('<html lang="en">', `<html lang="en" data-theme="${settings.theme}"${speakerLayout}>`)
        .replace('<head>', `<head><meta name="csp-nonce" content="${nonce}">`)
        .replace(`href="${defaultFavicon.svg}"`, `href="${favicon.svg}"`)
        .replace(`href="${defaultFavicon.png}"`, `href="${favicon.png}"`)
        .replace(`href="${defaultInstall.appleTouch}"`, `href="${install.appleTouch}"`)
        .replace(`href="${defaultInstall.manifest}"`, `href="${install.manifest}"`);
      return reply.type('text/html').send(document);
    };
    await app.register(staticFiles, { root: options.staticDirectory, preCompressed: true });
    app.get('/', async (request, reply) => sendIndex(request, reply));
    app.get('/index.html', async (request, reply) => sendIndex(request, reply));
    app.setNotFoundHandler(sendIndex);
  }
  app.addHook('preClose', async () => {
    uploadShutdown.abort();
    registration?.close();
    regexSearch.close();
    await operator.close();
    await lan.close();
    await pictures.close();
    await services?.coordinator.shutdown();
  });
  app.addHook('onClose', async () => { try { downloads.close(); await services?.backups.close(); } finally { services?.store.close(); } });
  try {
    if (options.listen) {
      const { host, port, signal, onBound } = options.listen;
      signal.throwIfAborted();
      await app.listen({ host, port });
      signal.throwIfAborted();
      onBound();
    }
    services = openDatabaseServices();
    if (options.listen) await lan.start();
  } catch (error) {
    await app.close();
    throw error;
  }
  const { store, storyReader, auth, coordinator, backups } = services;
  await operator.start(auth.hasOwner());
  if (!options.listen?.signal.aborted) {
    try { prunePreUpgradeSnapshots(options.database); }
    catch (error) { console.warn('Pre-upgrade backup cleanup deferred.', error); }
  }
  acceptingRequests = true;
  return { app, store, coordinator, lan };
}
