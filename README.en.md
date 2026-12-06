# ORE — Open Roleplay Engine

[Русский](README.md) | **English**

**Download for Windows x64.** Get `ORE-launcher.bat` from [Releases](https://github.com/olegpro171/Open-Roleplay-Engine/releases).

ORE is an app for chatting with AI, built for long-running roleplay or writing stories. It focuses on long-term memory and easy setup while giving you detailed control over prompts. The app opens in a browser. You can also access it from your phone on the same local network.

## Quick start

To get started, you’ll need a computer and access to an OpenAI-compatible Chat Completions API.

### API options

- [Z.ai API](https://docs.z.ai/guides/overview/quick-start) gives you pay-as-you-go access to GLM models.
- [GLM Coding Plan](https://z.ai/subscribe) worked with ORE in testing. Z.ai lists SillyTavern, an app similar to ORE, among its supported apps. [Supported tools](https://docs.z.ai/devpack/tool/others#supported-tools), [subscription terms](https://docs.z.ai/legal-agreement/subscription-terms#4-usage-rules).
- [NanoGPT](https://nano-gpt.com/models/text?scope=subscription) offers a subscription covering many open-weight AI models, including GLM and DeepSeek.
- [OpenRouter](https://openrouter.ai/pricing) offers access to a wide range of models, including proprietary models such as GPT, Claude, and Gemini. Paid models are billed by usage.
- **Local models.** If you have a powerful PC and want to avoid API costs, you can run some AI models locally. For example, [LM Studio](https://lmstudio.ai/docs/developer/openai-compat) can run a local API server.

Find your provider’s API base URL and get an API key if required.

Next, install **Open Roleplay Engine**.

- **Windows x64.** Download `ORE-launcher.bat` from [Releases](https://github.com/olegpro171/Open-Roleplay-Engine/releases) and run it. Press **Enter** on **Start ORE**.
- **macOS / Linux.** Clone the repository and start `ORE-source-launcher.command` on macOS or `./ORE-source-launcher.sh` on glibc Linux. [Source setup](#running-from-a-source-checkout)

After ORE starts, open the displayed address and create the owner password. You’ll need this password to access the app from other devices on your local network.

If the app starts in a different language than you want, go to **Settings → Interface → Interface language**.

On the **New chat** page, click **Create** in the **Connection** panel.

1. Enter your provider’s **API base URL**, for example `https://openrouter.ai/api/v1` or `https://api.z.ai/api/paas/v4`, and enter the **API key** if required.
2. Open **Model identifier** and select a model for this Connection or enter its identifier manually.
3. **Send test message** checks whether the selected model responds. If the test succeeds, save the Connection.

That completes the technical setup.

Next, create or import a character. In the **Character** panel, click **Create**, fill in the name and description, and save the character. Add a greeting if you want the character to start the conversation. If you already have a card, choose **Characters → Import character**. ORE reads V1/V2/V3 cards from JSON and PNG files.

Select a character and, optionally, a persona, which describes who you’re playing. Click **Start chat**.

To create another chat, choose **Libraries → Chats → New chat**. You can also import a one-on-one chat from another app in SillyTavern-compatible JSONL format under **Libraries → Chats**.

## A word from the author

Why another app for chatting with AI? I wanted a simple app with built-in long-term memory that was easy to set up. I couldn’t find a project that met those needs without compromises, so I created my own. Above all, this is a passion project.

I used AI to help develop the project and tested the workflows by hand. I have high standards for interface quality and usability, so I test different workflows repeatedly and keep refining the interface.

The app is still in active development, and there may be rough edges. My goal is to polish the features already there and keep the app simple. I’d be grateful for bug reports through [GitHub Issues](https://github.com/olegpro171/Open-Roleplay-Engine/issues).

The guiding principle of this project is simplicity. I prefer to add only features that make the app easier to use or improve the quality of AI responses.

## What you will find here

- A library for characters, personas, and lorebooks.
- A prompt editor and a preview of the assembled messages.
- English and Russian interface languages and several themes.
- Phone access over the local network and data backups.
- No analytics or telemetry collection.

## Layered Narrative Memory

To keep a long story within the input budget, ORE summarizes older turns and sends recent turns to the model verbatim. As the story grows, ORE combines groups of summaries into more compact summaries at the next level.

In **Chat settings → Context**, choose **Fit input target** or **Maximum compression**. Maximum compression keeps the newest protected turns and summarizes older history as soon as complete groups become available. The first Send waits for any outstanding compression. In the memory preset, you can set the minimum number of verbatim turns, group sizes, and summarization prompts. Under **Inspect memory**, you can read a summary, check it against the original turns, and make corrections.

How well the system works depends on the AI model’s ability to extract facts from text and compress earlier summaries while keeping important facts and dropping unnecessary details.

## Installation

You need a computer, a browser, and access to a model provider.

### Windows launcher

The installation script is `ORE-launcher.bat`. Download it from [Releases](https://github.com/olegpro171/Open-Roleplay-Engine/releases).

Place the file in the folder where you want to install ORE and double-click it.

ORE starts after three seconds. Press **Enter** to start immediately, or press an arrow key to stop the countdown and choose an action. On first use the launcher downloads and verifies the latest Windows package, installs it in `ORE-internal/`, and starts ORE. On later launches, ORE prepares updates in the background. When the console says an update is ready, restart ORE.

In **Launcher settings**, choose what opens once ORE is ready. The default is your usual browser. To use an installed ORE web app, choose **Open a web app shortcut…** and select its Windows `.lnk` file. Choose **Open nothing** to open ORE yourself using the address in the launcher.

To stay on a particular version, use the arrow keys to choose **Manage versions**. Select an installed build or choose **Browse releases**, then confirm **Use this version**. Both lists show the title published on GitHub. Opening Manage versions refreshes titles and keeps them available offline. The launcher checks the build against your database before switching. A fixed version starts offline and pauses automatic updates. Choose **Latest release · Automatic updates** to resume them. Press **Esc** to go back.

If installed program files are missing or damaged, choose **Manage versions → Browse releases**, select the installed release, then choose **Repair installed files**. Repair needs an internet connection and can be retried after an interruption. Your chats and version choice stay in place.

If an older launcher can’t update ORE, download the new launcher from [Releases](https://github.com/olegpro171/Open-Roleplay-Engine/releases), stop the app, replace `ORE-launcher.bat` beside the existing `ORE-internal/` folder, and double-click it.

The `ORE-internal/` folder contains the app’s data. Deleting it will remove your saved data.

On Windows x64, the launcher uses the built-in 64-bit Windows PowerShell 5.1 and .NET.

### Running from a source checkout

The macOS and glibc Linux source launchers require Git and system Perl 5 with its core modules. You can check them with `git --version` and `perl -v`. From a terminal, run:

```sh
git clone https://github.com/olegpro171/Open-Roleplay-Engine.git
cd Open-Roleplay-Engine
./ORE-source-launcher.sh
```

The launcher opens with **Start ORE**, **Manage versions** and **Launcher settings**. ORE starts after three idle seconds. Press an arrow key to choose another action. In **Manage versions** you can pin an installed build, choose the stable or early access channel, or select a moved database. In **Launcher settings** choose the default browser, an installed ORE web app (macOS `.app` or Linux `.desktop`), or **Open nothing**.

On macOS you can also double-click `ORE-source-launcher.command` in the clone. First launch downloads a private Node runtime and compiles ORE. Later launches reuse the matching build. If an update or a channel switch changes the launcher itself, open it again when prompted to start ORE. A clean `main` follows the stable channel. For early access, stop ORE and choose **Manage versions → Early access (develop)**, then **Start ORE**. Choose **Stable (main)** to switch back. Switching requires a clean official checkout and an internet connection. Selecting a channel resumes updates if a build was pinned. An older build must support your saved database schema.

Local edits are built on each launch and pause updates. Other branches and forks run locally. If a build fails, use `./ORE-source-launcher.sh --installed` to explicitly start the installed version. On a headless machine set `ORE_OPEN_BROWSER=0`.

**For development**, run `.\start-dev.bat` on Windows or `./start-dev.sh` on macOS/Linux. These scripts use system Node 22.14+ (22.x) or 24.x and npm, build the working tree on every launch and skip Git updates. Stop ORE with **Ctrl+C** before restarting. [Source build and recovery details](docs/RELEASES.md#working-tree-development)

## Troubleshooting

**ORE won’t start after a Windows update.** Read the error in the launcher and open **Manage versions**. Choose the build marked **Last started successfully** or **Previous working version**. If the database has moved, choose **Open chats from a moved or restored database…** and select its new location. Then choose **Start ORE**. If the build cannot read the saved database, consult the [recovery guide](docs/RELEASES.md#database-upgrades-and-explicit-recovery).

If the launcher menu itself is unavailable, stop ORE and run this command in PowerShell from the folder containing `ORE-launcher.bat`.

```powershell
.\ORE-internal\recover-app.bat --list
```

If the list shows a previous working build, run `.\ORE-internal\recover-app.bat --previous`. Recovery checks that the build can read your saved database. If it succeeds, start `ORE-launcher.bat` again. To resume updates, choose **Latest release · Automatic updates** in the launcher, or stop ORE and run `.\ORE-internal\recover-app.bat --resume-updates`.

On macOS or Linux, run `./recover.command --list` from the portable installation folder. [Recovery options](docs/RELEASES.md#database-upgrades-and-explicit-recovery) · [Older installations](docs/RELEASES.md#legacy-installations)

## Phone access

Enable access under **Settings → Access → Phone / LAN access** on the server computer. Connect your phone to the same trusted local network, open the recommended hostname address, and bookmark it. Keep the computer awake and ORE running.

On Windows, ORE publishes its own `.local` name on the selected network. You can keep the bookmark when the router assigns a new IPv4 address or you rename the computer. If you have an older Windows bookmark that opens only intermittently, replace it with the address now shown in Settings. On macOS, keep using the Mac’s Bonjour name.

If the hostname fails, open the local IPv4 address shown alongside it. Switching addresses may require signing in again. If IPv4 works, check whether Wi-Fi, a VPN or Windows Firewall blocks multicast DNS (UDP port 5353) on your trusted private network. If both addresses fail, check that ORE selected the network your phone uses. On Windows, check that the firewall allows incoming connections to ORE’s `node.exe` on that private network. The Windows launcher uses the copy under `ORE-internal/runtime/`. Settings shows the current IPv4 address while LAN access is listening.

On a Linux server with UFW enabled, allow incoming TCP connections to ORE from your trusted local subnet. The following example is for a Raspberry Pi running ORE on port `3000` with Wi-Fi interface `wlan0` on subnet `192.168.1.0/24`.

```sh
sudo ufw allow in on wlan0 from 192.168.1.0/24 to any port 3000 proto tcp
```

Use your server’s interface name and the subnet and port shown in ORE’s LAN settings.

## Data and backups

The app stores chat content, character data, API keys, and other data locally on the computer where it is installed.

By default, Windows launcher installations use `ORE-internal/data/roleplay.sqlite` and `ORE-internal/.env`. When running from source, ORE uses `data/roleplay.sqlite` and `.env` in the repository folder.

ORE sends request content to the model endpoint you configure. That service’s privacy policies apply.

## Moving ORE to another folder on Windows

You can move ORE to another folder. Your chats, settings, and other data move with the `ORE-internal/` folder.

1. Save a backup from **Settings → Data → Data backup** outside the installation folder. Press **Ctrl+C** in the launcher window and wait for ORE to stop.
2. Move `ORE-launcher.bat` and the `ORE-internal/` folder to a writable local folder with no existing ORE installation. Keep the launcher next to the folder and keep the `ORE-internal` name.
3. Run `ORE-launcher.bat` from the new folder and check that your saved chats open.

## Uninstalling ORE

1. To keep your chats, memory, libraries, and Connections, create a backup in **Settings → Data → Data backup** and save it outside the folder you plan to delete. Copy any custom language packs you want to keep separately. See [what a backup contains](docs/DATA.md#content-backups).
2. Press **Ctrl+C** in the terminal or launcher window where ORE is running and wait for it to stop. Closing the browser tab leaves the server running.
3. **Windows.** Delete `ORE-launcher.bat` and the `ORE-internal/` folder. This deletes the app and its saved data. **If you ran ORE from source**, delete the repository folder.

**Temporary files.** If the Windows launcher is interrupted, it can leave `ore-types-*` folders in `%TEMP%`. You can delete these folders manually once ORE has stopped.

Drafts, some preferences, and cookies are stored in the browser on the device you used to access ORE. To remove them, clear site data for the ORE address on each device.

## How to report a bug

- **Report a bug.** Check [GitHub Issues](https://github.com/olegpro171/Open-Roleplay-Engine/issues) for similar reports. If there are none, click **New issue**. Describe the problem and how you encountered it. Include your ORE version, browser, and operating system. If it helps reproduce the problem, attach a screenshot or screen recording. Keep your API keys and ORE backups private.
- **Open a pull request.** You can submit a pull request directly for typo fixes, translation corrections, and small fixes where the expected behavior is clear. For new features or changes to prompts, memory, or saved data, discuss the proposal with the maintainer in [GitHub Issues](https://github.com/olegpro171/Open-Roleplay-Engine/issues) first. Fork the repository, create a branch from the latest `develop`, and target `develop` in the upstream repository. Explain why the change is needed, how to test it, and which checks you ran. Link any related issue. Include screenshots for interface changes and regression test results for changes to memory or data storage.

The maintainer merges accepted changes into `develop`, checks the release candidate on `staging`, and promotes the verified commit to `main`. See the [release guide](docs/RELEASES.md#automated-windows-releases) for details.

## Development

Before changing the application, read [AGENTS.md](AGENTS.md), the [product contract](CONCEPTS.md), and the [architecture and development guide](IMPLEMENTATION.md). These documents link to detailed subsystem contracts.

For source development, use Node 24 or Node 22.14+ within major 22.

```sh
npm run build     # Typecheck and build
npm test          # Core, server, and persistence tests
npm run test:e2e  # Browser workflows. Build first
npm run check     # Build and both test suites
```

Browser tests require `npx playwright install chromium webkit` and permission to run local servers. The WebKit test checks that selecting lorebook entries preserves the scroll position in Safari’s browser engine. Tests use temporary data and mock providers.

## License

ORE’s source code is available under the [GNU Affero General Public License, version 3](LICENSE) (`AGPL-3.0-only`). Copyright © 2026 Oleg (olegpro171) and ORE contributors.

The license allows you to use, modify, and distribute ORE. When distributing a build, you must make the corresponding source code available to recipients. If users interact with your modified version over a network, you must offer them its source code at no charge. See the English license text for the full terms.

Third-party dependencies and adapted assets retain their licenses and notices.
