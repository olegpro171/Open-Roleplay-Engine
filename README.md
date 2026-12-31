# ORE — Open Roleplay Engine

ORE is a local LLM frontend focused on story writing. It uses TypeScript, React, Fastify, and SQLite. For accepted product behavior, see the [product contract](CONCEPTS.md).

## Develop locally

Use Git, npm, and Node.js 24.x or 22.14+ within the 22.x series. Fork the repository, then create your working branch from the latest upstream `develop`.

From the repository root, install the locked dependencies:

```sh
npm ci
```

For watch mode, run `npm run dev` and `npm run dev:ui` in separate terminals. Open the Vite URL printed by the UI command. To build and serve the working tree, run `.\start-dev.bat` on Windows or `./start-dev.sh` on macOS and Linux. Stop the running server with **Ctrl+C** before restarting it.

Set `ROLEPLAY_DATABASE` to a separate SQLite file for development, especially when testing migrations or data changes. See the [development commands](IMPLEMENTATION.md#development-commands) and [launcher and packaging guide](docs/RELEASES.md#working-tree-development).

## Verify changes

| Command | Purpose |
| --- | --- |
| `npm run build` | Typecheck and build the client, server and knowledge indexes |
| `npm run knowledge:check` | Validate technical facts and [guide materials](docs/guide/AUTHORING.md) without building the app |
| `npm run knowledge:search -- "Lorebooks"` | Preview MCP search from the working tree. See [search review](docs/guide/AUTHORING.md#local-checks) for editorial commands |
| `npm test` | Run the Vitest suite |
| `npx playwright install chromium webkit` | Install the browsers used by Playwright |
| `npm run test:e2e` | Run browser workflows after building |
| `npm run check` | Build and run both test suites |

Tests use temporary data and mock model providers. For focused commands and local test requirements, see the [development guide](IMPLEMENTATION.md#development-commands).

## Contribute

Start with the [repository working agreement](AGENTS.md) and [module map](IMPLEMENTATION.md#module-map).

- **Report a bug.** Search for an existing report first. Include reproduction steps, expected and actual behavior, the ORE version, browser, and operating system. Keep API keys and backups private. [GitHub Issues](https://github.com/olegpro171/Open-Roleplay-Engine/issues)
- **Propose a change.** Small fixes with clear expected behavior can go straight to a pull request. Discuss new features and changes to prompts, memory, or saved data in [GitHub Issues](https://github.com/olegpro171/Open-Roleplay-Engine/issues) first.
- **Open a pull request against `develop`.** Explain why the change is needed, how to test it, and which checks you ran. Link related issues. Include screenshots for interface changes and regression test results for memory or storage changes.

Development happens on `develop`. Release candidates are qualified on `staging` and the verified commit is promoted to `main`. See the [release workflow](docs/RELEASES.md#automated-windows-releases).

## License

ORE is licensed under the [GNU Affero General Public License, version 3](LICENSE) (`AGPL-3.0-only`). Copyright © 2026 Oleg (olegpro171) and ORE contributors. Third-party dependencies and adapted assets retain their licenses and notices.
