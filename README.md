# DSH Community Plugins

English | [中文](README.zh.md)

[![CI](https://github.com/Proton1917/dsh-harness-plugin/actions/workflows/ci.yml/badge.svg)](https://github.com/Proton1917/dsh-harness-plugin/actions/workflows/ci.yml)

This community repository contains four Web plugins and a terminal interface for DeepSeek Harness. Each package owns one `dsh.bundle` layer and can be installed, removed, or upgraded independently. DeepSeek does not sponsor or endorse the project.

## Plugins

| Package | What it adds |
|---|---|
| `@proton1917/dsh-live-stats` | Live input, output, total-token, cache, latency, and streaming-throughput statistics |
| `@proton1917/dsh-web-background` | A conversation-aligned background and semantic glass-theme overrides |
| `@proton1917/dsh-brand-mascot` | Optional sidebar mascot, brand treatment, and agent persona |
| `@proton1917/dsh-medical` | A disabled-by-default medical case desk and a toolless Medical Agent Preset |
| [`@proton1917/dsh-tui`](packages/tui/README.md) | Full-screen terminal with DSH Agent Presets, streaming chat, tool results, approvals and session history |

The packages do not import source or mutable runtime state from one another. Removing one package retracts only the Cordis registrations, DOM, styles, projections, commands, or slots that it owns.

## Install the release packages

The release commands below cover the Web plugins. The [terminal installation](packages/tui/README.md) uses its own Profile and the source checkout.

The `v0.1.0` release targets the registry-installable DSH `0.1.1-rc.2` line. Install one or more prebuilt tarballs directly into the Web Profile:

```sh
dsh plugin --profile web add https://github.com/Proton1917/dsh-harness-plugin/releases/download/v0.1.0/proton1917-dsh-live-stats-0.1.0.tgz
dsh plugin --profile web add https://github.com/Proton1917/dsh-harness-plugin/releases/download/v0.1.0/proton1917-dsh-web-background-0.1.0.tgz
dsh plugin --profile web add https://github.com/Proton1917/dsh-harness-plugin/releases/download/v0.1.0/proton1917-dsh-brand-mascot-0.1.0.tgz
dsh plugin --profile web add https://github.com/Proton1917/dsh-harness-plugin/releases/download/v0.1.0/proton1917-dsh-medical-0.1.0.tgz
```

Restart `dsh web` after changing Profile Bundle membership. Inspect the composed layers without starting the server:

```sh
dsh --profile web --dump-config
```

### Enable the Medical Agent Preset

The medical package ships a managed preset installer. On DSH 0.3.0-rc.2 it generates a local declaration bundle and selects it in the Web Profile. Install the package first, then run:

```sh
pnpm --dir "${DSH_HOME:-$HOME/.dsh}/profiles/web" exec dsh-medical-preset install
```

Open Settings → General, configure an exact Provider ID, Model ID, and reasoning effort available in the DSH model selector, then enable Medical case analysis. The current `main` checkout defaults to the OpenRouter route `anthropic / anthropic/claude-opus-5.5 / medium`, locked to Anthropic; immutable `v0.1.0` assets retain their published defaults. The plugin accepts another configured DSH route and does not require Opus.

Before removing the medical package, remove its managed preset:

```sh
pnpm --dir "${DSH_HOME:-$HOME/.dsh}/profiles/web" exec dsh-medical-preset remove
dsh plugin --profile web remove @proton1917/dsh-medical
```

The installer updates or removes only a directory carrying its management marker. It refuses to overwrite or delete an unmanaged `medical` preset. The generated private `@proton1917/dsh-medical-preset` bundle owns the fifth mode; it is not an additional published plugin. Removal deselects that bundle before deleting its managed files.

## Install from a checkout

Clone the repository and install the package directories you want:

```sh
git clone https://github.com/Proton1917/dsh-harness-plugin.git
cd dsh-harness-plugin
pnpm install
pnpm run build
dsh plugin --profile web add ./packages/live-stats
dsh plugin --profile web add ./packages/web-background
dsh plugin --profile web add ./packages/brand-mascot
dsh plugin --profile web add ./packages/medical
pnpm run medical:preset:install
```

Install each package from its directory. For the terminal interface, run `dsh plugin --profile tui add ./packages/tui` and launch `dsh tui`. The [zsh shortcut](packages/tui/README.md) makes `dsh` open the terminal directly.

## Medical data and output boundaries

Medical analysis is off after installation. On the current `main` checkout, each structured case creates a fresh Medical-mode Session with a deterministic title and the standard Session Log. The same complete medical prompt, configured route, and history remain active for cache-friendly follow-up turns while no model-callable tools are exposed.

De-identify every case before submission. Do not enter names, identity numbers, phone numbers, addresses, hospital numbers, or other direct identifiers. Users remain responsible for organizational policy, patient authorization, provider data terms, and applicable law.

The output supports medical education, research, and clinician-reviewed decision support. Urgent findings require direct clinical assessment. The model must mark missing facts, avoid invented case details, and avoid claiming current guideline or literature retrieval that did not occur.

## Compatibility

The four `v0.1.0` Web packages target DSH `0.1.1-rc.2`. The current source checkout targets DSH `0.3.0-rc.2`, with exact DSH development dependencies from npm.

## Development

```sh
pnpm install
pnpm run ci
pnpm run pack:check
pnpm audit
git diff --check
```

`pnpm run ci` checks types, builds each package and runs the tests. The terminal test installs the built plugin in an isolated DSH home and edits a draft in a PTY. `pnpm run pack:check` lists the files shipped by each tarball. Validate Web changes in Harness Web and terminal changes in an interactive terminal.

Dependency maintenance includes `pnpm audit` across production and development dependencies and all severity levels. The scoped overrides in `pnpm-workspace.yaml` select security patches for the pinned DSH assembly, HTTP handling, URI and IP parsing, Zod, Hono, Vite, MCP clients and servers, image decoding, and LibreOffice dependency. MCP SDK uses `@hono/node-server 2.1.6` for the path handling and WebSocket upgrade security fixes. Hono uses `4.13.16` for its mount, router, CSS, CSRF, and form-validation fixes. The qs override selects `6.16.1` for `GHSA-6pq8-jhm2-2vcw`, including Express dependencies of MCP SDK. The Web plugins use Vitest `^4.1.12` and the terminal uses `node:test`. Live Stats pins Zod `4.6.6` to share DSH's schema types. The workspace explicitly installs MCP SDK `1.32.0` to provide Google GenAI's optional peer. These overrides apply to this workspace. The official Desktop Host receives its dependencies through the application's built-in updater.

## Brand and licenses

The source is distributed under BSD-3-Clause. Tokenizer provenance is recorded in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Image permissions and limitations are recorded in [ASSET_NOTICE.md](ASSET_NOTICE.md) and the package-level notices.

“DeepSeek Harness” identifies compatibility with the upstream project. The name and official brand materials remain subject to the upstream [brand guidelines](https://github.com/deepseek-ai/deepseek-harness/blob/master/BRAND_GUIDELINES.md). This repository does not claim official sponsorship, partnership, or endorsement.
