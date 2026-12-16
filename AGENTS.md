# AGENTS.md

This open-source repository owns independently installable DeepSeek Harness plugins. It is a pnpm workspace installed into local profiles by linking individual `packages/*` directories and remains separate from the upstream Harness fork.

## Repository scope

- The four Web plugins are `@proton1917/dsh-live-stats`, `@proton1917/dsh-web-background`, `@proton1917/dsh-brand-mascot`, and `@proton1917/dsh-medical`.
- Each installable plugin owns one npm package, one `dsh.bundle` declaration, its own Cordis plugin row and its own lifecycle. The workspace root is not a DSH plugin and must not declare `dsh.bundle`.
- Keep packages independent. Do not import source files or mutable runtime state across package directories. Shared behavior must first justify a separate shared package.
- Future capabilities belong in new packages under this repository, not inside an unrelated current package. Update this file, the root README, workspace configuration, and Profile installation procedure in the same change.
- Do not copy these packages, their images, or their source into `~/deepseek-harness/packages/`. Upstream Harness updates must remain independent of this repository.
- Public redistribution of both repository-owned image derivatives is authorized under BSD-3-Clause. Preserve the root and package-level asset notices and do not imply rights in third-party trademarks, characters, or source works beyond that authorization.

## Package ownership

- `packages/tui` owns the full-screen terminal, input editing, transcript, pickers and terminal integration test. Its `tui` Profile adds the official Agent Presets, Cordis Host runner and terminal driver to `dsh-base`. Generate the preset declarations from the installed `dsh-sdk-preset` package during the build. The terminal owns stdin and stdout. Keep local reference material outside Git, builds and release packages.
- `packages/live-stats` owns the replayable live token projection, DeepSeek tokenizer, latency/token row, TPS row, locale namespace, and their tests. Cache-hit percentage belongs in the built-in usage panel.
- `packages/web-background` owns `background.webp`, conversation-aligned backdrop DOM, semantic theme-token overrides, and their tests.
- `packages/brand-mascot` owns `mascot.webp`, the `sidebar.brand.mark` / `sidebar.brand.name` occupants, mascot-card and portrait-mark CSS treatment, the additive `brand-mascot:persona` system-prompt section, and their tests.
- `packages/medical` owns medical admission settings, the `medical` Agent Preset source and sync script, persistent cache-stable routing, case validation and prompt rendering, the sidebar structured-case desk, the General settings row, and their tests.
- Every package exposes `./client` only when it has a browser half. Browser-only packages retain an empty Host `apply()` so the Loader owns their activation and lifecycle.
- Every package keeps exact dependency and `dsh.client.inject` metadata for the services it actually consumes. Client injection metadata never substitutes for `slots.inject()` when registering into a slot declared by another package.

## Product invariants

- `packages/web-background/src/assets/background.webp` is the blue-sky flower runtime background. Preserve the full composition and Retina-ready resolution; do not replace it with the brand portrait.
- The clear background layer is centered and sized from the live `[data-conversation-scroll]` rectangle. Sidebar collapse, expansion, detail panels, and window resizing must update that rectangle.
- `packages/brand-mascot/src/assets/mascot.webp` is the glasses-character brand portrait. In the expanded sidebar, display the full image underneath the complete official `DeepSeek HARNESS` wordmark. In the collapsed rail, reuse the full composition as a 26×34 rounded portrait mark and reveal the official panel toggle on hover; do not crop either treatment to the face.
- The explicitly adult brand persona is a distinct order-10 prompt section for ordinary non-complete presets. Minimal mode requires an exact-Agent shadow of the active Host's persona section (`deployment:persona-prefix`), using the Host's placement and containing its original complete prompt plus the compact tags; retract it on preset change or Agent disposal. Medical mode never receives the shadow and keeps its complete medical prompt. Keep both paths in Host source rather than a machine-local profile override.
- Host event handlers classify a target Agent through the owning plugin's injected `ctx.agentPresets.composedPreset(agent.ctx)`. Never read `agent.ctx.agentPresets`: the Agent context does not own the roster injection, and throwing from a synchronous `agent/created` listener vetoes every new Session.
- Keep text and input surfaces readable through semantic theme-token overrides and scrims. Preserve light, dark, high-contrast, and reduced-motion behavior.
- Register DOM, observers, slots, locale dictionaries, projections, and theme overrides through Cordis effects with complete disposal. Registrations into host-owned slots use `ctx.slots.inject()`. HMR must not accumulate duplicate nodes, styles, listeners, or registrations.
- Live token counts may estimate in-progress usage, but final provider usage replaces the estimate. OpenRouter TPS uses the latest completed generation's native output count and generation time. Label local per-call stream samples as estimates, show the measured call and serving provider, and keep cumulative session averages out of the TPS display.
- Medical analysis is disabled by default. Disabling it rejects new Medical-mode requests but never aborts a request already inside the Agent Loop. Every structured case creates a fresh `medical` DSH session, assigns its deterministic title before the Prompt, records the case as a standard `user/message`, and uses the Anthropic-locked OpenRouter route `anthropic` / `anthropic/claude-opus-5.5` / `medium` by default. Rename or Prompt failure never opens the new session.
- The sidebar launcher owns structured input only. Unorganized direct submission belongs to the real `medical` Agent Preset, which appears fifth in the official preset roster. Its source lives under `packages/medical/agent-presets/medical`; the managed runtime copy lives under `${DSH_HOME:-$HOME/.dsh}/.agent-presets/medical`.
- Every medical request uses a complete medical system prompt, suppresses runtime context, exposes no tool schemas, and denies tool execution. The structured launcher and direct unorganized input both use the real `medical` Agent Preset. Medical mode adds no step or turn limiter: it keeps the same route across user turns so conversation history and provider cache prefixes remain reusable while the Agent stays composed on the preset.
- Medical routing is Session-local. Record route intent with `model/selection`; only the Agent Loop writes turn-enclosed `request/header` snapshots. The model selector reads the Host projection. The plugin never calls `session.selectModel`, because that user action also persists the selected route as the global Agent default.
- Medical input must be de-identified before submission. The UI warning is non-blocking; no name, identity number, phone number, address, hospital number, or other direct identifier belongs in a case. The model must not invent missing clinical facts, current guideline retrieval, PMID, DOI, or other unperformed-source claims.

## Local integration

- The `web` profile mounts `@deepseek-ai/dsh-base`, `@deepseek-ai/dsh-web-app`, and each of the four Web plugins exactly once. Inspect `dsh --profile web --dump-config` before changing Profile wiring.
- Install `@proton1917/dsh-tui` in the separate `tui` Profile using the [terminal instructions](packages/tui/README.md). Preserve the DSH launcher for explicit arguments and keep the terminal driver out of the Web and Desktop Profiles. The pinned pi-tui patch handles atomic folded pastes, mouse selection, prompt navigation and scrolling within the conversation pane.
- Install and remove plugin links with `dsh plugin --profile web add <package-directory>` and `dsh plugin --profile web remove <package-name>`; never hand-edit generated Profile dependencies or bundle arrays.
- Install and remove the fifth mode with `pnpm run medical:preset:install` and `pnpm run medical:preset:remove`. The scripts generate a private local declaration bundle in the managed directory and install/remove it through the official Profile CLI. They may update or delete only a directory carrying their management marker; an unmanaged same-name preset is never overwritten or removed.
- QQ Bot lives in the separate `~/.dsh/profiles/qqbot` profile. Never commit its AppID, AppSecret, generated patch, or other credentials here.
- Treat upstream brand-slot changes as compatibility work. The plugin targets only the current `sidebar.brand.mark` and `sidebar.brand.name` declarations and does not preserve obsolete DOM selectors.
- The current source compatibility assembly and every exact dev dependency target DSH `0.3.0-rc.2`; package peer ranges target the same prerelease line. Client plugins use Cordis `Context` directly, Session and Workspace faces from their API Controller packages, configuration forms from `dsh-client-ui-settings`, and slot declarations from `dsh-client-ui-renderer`; never restore the removed aggregate `dsh-client-runtime`. Durable projections keep `stateSchema` plus an explicit Client `wire`; in-flight statistics consume Session Controller transient `assistant/live-chunk` entries.

## Development and delivery

- Community releases require the `dsh-plugin` GitHub topic, a current default branch, one tested external install command per package, package-local license material, and immutable GitHub Release assets. Keep the workspace root private; each `packages/*` manifest is independently publishable.
- Release compatibility names the newest DSH version that public package managers can install and that this repository has verified. A newer Harness source tag does not widen the claim until its external package dependencies are available and the plugins are rebuilt against them.
- Inspect `git status`, the active branch, and the relevant package source and tests before editing. Preserve unrelated user changes.
- Run `pnpm run ci`, `pnpm run pack:check`, and `git diff --check` after source, manifest, or asset changes. Asset-only changes still require a rebuild because images are inlined into each owning package's `lib/client.js`.
- Validate Web changes in the real Harness Web application. Check expanded and collapsed sidebars, background alignment, live statistics, the medical enable switch and case desk, four independently installed Web bundles, and absence of duplicate plugin DOM. Check terminal changes through the installed CLI in a PTY, including keyboard focus, resize, and terminal restoration.
- Package-level acceptance includes an isolated install/remove check. Removing a plugin retracts only its own capability. Removing the medical package also requires removing its managed Agent Preset first.
- Commit intentional changes, push the current feature branch to `Proton1917/dsh-harness-plugin`, and open or update the pull request that owns the change. Do not add an unrelated refactor to the brand/background repair pull request and do not claim `main` contains a change until it is merged.
