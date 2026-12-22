# ADR-0026: A Psychoscript GUI plugin for OpenCode Desktop 2.6+

Status: accepted

Supersedes [ADR-0025](0025-desktop-gui-bundle.md).

## Context

OpenCode Desktop 2.6 replaced the Electron/SolidJS host (Rune, contract 1.22)
and dropped the legacy GUI plugin contract: the server no longer loads
`./gui-experimental` as a prebuilt Electron `.cjs` bundle — it resolves the
export to a **`plugin.toml` manifest** and logs _"legacy Electron .cjs GUI
bundle is no longer supported"_ for the old shape, so the panel disappeared
from the desktop app on 2.6. The new GUI half is a **Psychoscript** plugin:
a folder with `plugin.toml` plus JavaScript/TypeScript source that the desktop
app loads directly (zero-build for folders, or a single prebuilt CommonJS
entry for npm packages). The host injects only `@opencode/*` and `@rune/*`
modules; panels, commands and menus are registered through a new
`WindowContext` with native `ui.*` node rendering instead of DOM JSX/CSS.

The desktop host's capabilities are default-deny: a third-party plugin that
calls `Server.RpcAsync` must declare `capabilities = ["server-rpc"]` in
`plugin.toml`, and the app asks the user to enable the plugin once (approval
is tied to the SHA-256 of its files). The old `@opencode/plugin` package still
carries `solid-js >=1.9.0` as a peer requirement, a requirement shape
`tests/dependency-pins.test.ts` cannot model — so it stays out of the
dependency tree and the contract-1.22 types remain mirrored locally.

## Decision

- `./gui-experimental` points to `./dist/gui/plugin.toml`; the plugin folder
  `dist/gui/` holds the manifest and `init.js` (one esbuild CJS bundle of
  `src/rates-usage/gui/init.ts`, target ES2021, `@opencode/*` and `@rune/*`
  external, emitted as `module.exports = <PluginHalf>`). `dist` is already in
  `package.json` `files`, so the published package carries the folder; the
  manifest's `version` is written from `package.json` at build time.
- The GUI source stays under `src/rates-usage/gui/` (the excisable slice),
  type-checked separately in `tsconfig.gui.json` against the local mirror
  `src/plugin/v2-gui-module.d.ts` (contract 1.22 globals + `@opencode/plugin`
  and `@opencode/ui`). `scripts/build-gui.mjs` (esbuild, plain node — no vite,
  no bun) replaces the Electron Vite config and also copies `plugin.toml` +
  `init.js` into `dev/opencode-plugin/` (gitignored) so the local-directory
  dev flow loads the GUI half from the same folder as `server.mjs`/`tui.mjs`.
- One window half (`plugin.defineWindow`) contributes:
  - the **Command Code** side panel tab (`AddPanel`, `icon: "status"`,
    `width: 360`, `description`, `launcher: true`, `mobile` switcher entry), gated
    per session via `enabled(sessionId)`: the session record's selected model
    `providerId` must be `commandcode`. The panel's own built-in launcher is the
    single **+** menu / New tab entry (it obeys the same `enabled` gate); there is
    no separate `session.panel` `MenuItem` — contributing one beside it listed a
    second "Command Code" row in the launcher. `onClose` releases the session's
    usage controller with the tab;
  - the palette command **Show Command Code rates and usage**
    (`AddCommand`, `section: "session"`, no slash command) with the same
    reactive `enabled` gate, opening the panel through
    `Layout.OpenPanel("rates-usage")`.
- Data on 2.6:
  - **Model payload** — the session's `providerId`/`modelId` select the
    record in the server's model catalog, read with
    `Server.Resource("/api/model", catalogVersion, true, { server })`
    (`items: true` splits the list off the UI thread; only the selected
    model's JSON is parsed; records resolve by their wire `id`). Its
    `settings.cmd` and `cost` feed the shared `ratesUsageSegmentsV2` /
    `panelRows` composition unchanged, so the desktop rows stay identical to the
    TUI's. The TUI's own lookup is untouched.
  - **Live usage** — the shared `createUsagePanel` controller runs per session
    in the window; its loader (`src/rates-usage/gui/rpc.ts`) calls
    `Server.RpcAsync("commandcode", "usage", input, { server, timeout: 60 })`
    — the same plugin-RPC port the v2 TUI calls (ADR-0020) — and unwraps the
    `{ output: … }` response through the shared `parseUsageOutcome`. RPC
    progress events do not cross this API, so partials are dropped; the panel
    settles on the full chain, seeded by its window-local last-good cache when
    reopened. Completed turns arrive from `Server.OnEvent` on `session.idle`
    and `session.execution.succeeded` (`{ allServers: true }`), filtered by
    session/server (`gui/idle.ts`). The window keeps one controller per
    `<server>\n<session>` while its panel is open; `onClose` and a session
    switching away from Command Code unmount it (clearing its 30 s clock).
  - **Rendering** — rows map to native `ui.*` nodes (`gui/render.ts`): semantic
    tokens (`text-strong`, `text-weak`, `bg-base`, …), `ui.progressBar` for the
    usage meters with tones success/warning/danger, and redraws requested via
    `ctx.CreateSignal()` + `view.Memo` version keys. The fixed default segment
    layout stays (no segment dialog on desktop, as before).
- `usage.ts`'s number formatting was rewritten in plain JS without `Intl` or
  `toLocaleString`: the Psychoscript runtime provides no `Intl` global, and the
  shared module is bundled into the GUI plugin as well as the TUI. For the
  values the renderer actually formats — integer token counts and integer
  request counts — `compact()` reproduces `Intl.NumberFormat("en-US",
{ notation: "compact", maximumFractionDigits: 2 })` (1005 → 1.01K,
  999.999 → 1K, 999999 → 1M, 1135619637 → 1.14B) and `groupThousands()`
  reproduces `toLocaleString("en-US")` (1234567 → 1,234,567). Arbitrary
  non-integer binary near-tie doubles (e.g. `1000 * 1.005`), `-0`, and
  request counts with more than three fractional digits can differ from
  `Intl` in the last digit; token/request counts are integers, and the TUI's
  pinned `tests/usage.test.ts` cases still pass.

## Verification

- `tests/gui-panel.test.ts`: manifest fields (contract pinned to `1.22`,
  `capabilities = ["server-rpc"]`), pure units (`rows`, `panel-model`, `rpc`,
  `idle`, `render`), and host-contract evaluation of the built
  `dist/gui/init.js` with stubbed host modules: a version-keyed `Memo` cache
  that reuses an unchanged frame and rebuilds on a usage landing, a refreshed
  catalog (changed rows verified) and a session version/model switch; exact
  require set (`@opencode/plugin`, `@opencode/ui`); a comment-stripped
  banned-identifier scan (including `Intl` and `toLocaleString(`); the
  panel+command contributions with **no** `MenuItem` beside the panel launcher;
  the Command Code gate; the model-catalog read; the usage RPC chain; and the
  close/model-switch controller teardown with cache-seeded reopen.
  `tests/usage.test.ts` covers the rounding/grouping edges.
- `tests/contract.test.ts` pins the export mapping and the entry's require set
  (`@opencode/*`, `@rune/*` only); `tests/plugin-install.test.ts` pins that
  `npm pack` ships `dist/gui/plugin.toml` and `dist/gui/init.js`.
- Live on desktop 2.6.6 / 2.6.7 (headless):
  - isolated `opencode-cli.exe serve`: the local dev directory reports
    `features: { server, tui, gui }`, active, and
    `GET /api/plugin/gui?id=commandcode&include=files` serves the manifest
    directory and `init.js`; `/api/model` lists 119 Command Code models
    carrying `settings.cmd` + `cost`.
  - isolated `opencode-desktop.exe --plugin-index --plugin-dir dist/gui` and
    `--plugin-dir dev/opencode-plugin`: `plugin: commandcode 2.5.1` shows
    `(contract 1.22, Dev, On)`, `panel: commandcode.rates-usage Command Code`
    and `command: commandcode.rates-usage` show the command with no plugin
    errors and no `session.panel` menu item.
- **In the running desktop window**: the panel body and its live usage were
  observed working in the user's desktop app while the local plugin was loaded
  (`dev/opencode-plugin`); the reported defect at that point was the duplicate
  "Command Code" launcher row caused by the separate `MenuItem`, removed
  since. The final revision — `MenuItem` removed plus the lifecycle, mobile
  and formatter changes — still needs one live smoke test in the desktop app
  (open/close/reopen the panel, the Usage segment, and the narrow-window
  switcher); the capability-approval prompt was not exercised in the recorded
  sessions.

## Consequences

- The desktop panel is restored for OpenCode Desktop 2.6+ with the same five
  segments and live usage path; the v1 server, v2 server and TUI contracts are
  unchanged. The shared number formatter changed implementation (no `Intl`) but
  keeps the TUI's pinned outputs.
- The desktop app asks the user once to enable the plugin with the
  `server-rpc` capability; the switch and Reload live in Settings › Extensions
  › Plugins.
- RPC progress partials are not shown on desktop (the RPC API has no event
  channel here); the panel fills when the chain settles.
- Slash commands stay absent on desktop and the segment layout dialog remains
  TUI-only, as in ADR-0025.
