# opencode-cmd-provider

opencode plugin + provider: `provider.commandcode` auto-registration, `[CMD]`
models, `COMMANDCODE_API_KEY` auth, `provider/*` streaming, plus a Rates &
usage slice. Domain vocabulary lives in `CONTEXT.md`; architectural
decisions in `docs/adr/`.

## Commands

- `npm run build` runs `tsc`, then `bun scripts/build-tui.ts`, then
  `npm run build:gui`. **`bun` must be on PATH** — the TUI (`dist/tui.js`) is
  built with bun because `tsc`'s `react-jsx` emit is non-reactive (props
  freeze; the sidebar never repaints). CI installs bun. The last step,
  `build:gui`, is plain node (esbuild) and needs no bun; it writes the
  Psychoscript plugin folder `dist/gui/` (`plugin.toml` + `init.js`).
- `npm test` = typecheck → unit → integration → contract → `format:check`.
- `npm run lint:secrets` scans the tree with secretlint for Command Code key
  material (`user_`/`cc_` + 8 characters, mirroring `provider/redact.ts`). It is
  a separate CI step, not part of `npm test`. `.secretlintrc.json` deliberately
  carries that one pattern and no generic heuristic; the credential-shaped
  fixtures in `tests/` are allowlisted by value, so a new sentinel fails the
  gate until it is added there.
- Single test: `npx tsx tests/<file>.test.ts`. Tests are plain `.test.ts` files
  run by `tsx` (no vitest/jest); helpers `run`/`assert`/`assertEqual` come from
  `tests/harness.ts`.
- **New test files must be added to the `test:unit` script in `package.json`**
  (it is an explicit `&&` list, not a glob) or CI won't run them.
- `npm run test:e2e` needs a real `opencode` binary and is excluded from
  `npm test`. Its headless `opencode run` leg deliberately skips — upstream
  opencode bug (anomalyco/opencode #14956, #5674). Don't "fix" the skip.
- `npm run test:e2e:v2` is the v2 counterpart: it installs the build at
  `.opencode/plugins/commandcode/` inside a throwaway temp project (v2 only
  accepts a **directory** as a configured local plugin path), runs a headless
  `opencode run`, and asserts the
  provider, all Snapshot models, and the integration as the host reports them
  back. Its `run` leg skips on the same upstream hang. Don't use `opencode
models` for this — v2 activates plugins asynchronously and the one-shot CLI
  can win that race (the API's `POST /api/plugin/await-activation` is the wait
  primitive).
- Both e2e scripts read `OPENCODE_BIN` and each skips when that binary belongs
  to the other host's line, so a v1 and a v2 install coexist on one machine:
  `npm install --prefix <dir> opencode-ai@1.18.30`, run that package's
  `postinstall.mjs` if npm skipped it (it fetches the platform binary), then
  `OPENCODE_BIN=<dir>/node_modules/.bin/opencode npm run test:e2e`.
- To run the working tree in your own v2 host, use `dev/opencode-plugin/` (it
  re-exports `dist/`): swap its absolute path in for the npm entry in the global
  `plugins` list, as CONTRIBUTING.md describes. **Never put a plugin under this
  repo's `.opencode/plugins/`.** v2 auto-loads that directory for every session
  started in the repo, and a second `commandcode` ID next to the installed npm
  copy makes `opencode plugin check`/`update` fail with "Duplicate plugin ID".

## Generated files — do not hand-edit

`src/catalog/snapshot.ts`, `src/catalog/facts.ts`,
`src/catalog/classification.ts`, and `src/rates-usage/catalog.ts` are generated
(`scripts/refresh-snapshot.mjs`, `scripts/refresh-classification.mjs`,
`scripts/refresh-deals.mjs`). Regenerate with `npm run refresh` — the snapshot
comes from the Command Code model catalog's client view
(`GET /provider/v1/models?view=client`, the only source of which models ship since
ADR-0024; `hidden` records never ship, and the plain listing endpoint is
annotate-only). The npm registry is still read for the `command-code` dist-tag
(`FACTS_PACKAGE_VERSION` feeds the version-gated `x-command-code-version`
header). `models.md` is no longer read at all — `scripts/parse-facts.mjs`,
`scripts/parse-modalities.mjs` and their fixtures/tests are gone. The
RSC fixtures (`tests/fixtures/rsc-*.txt`) and the models-page index fixture
(`tests/fixtures/models-page.html`, issue #131) are re-captured from the
live docs pages (`scripts/capture-rsc-fixtures.mjs`, all-or-nothing, loud on
any failure); the classification module and the deals catalog are regenerated
from the freshly captured fixtures, so fixtures, catalogs, and the
fixture-based unit tests stay in lockstep. The cron commits the fixtures
alongside the catalogs when upstream moved. Standalone live regeneration:
`npm run refresh:deals` / `npm run refresh:classification` (5xx/network →
fixture fallback, 4xx fails loudly); offline-only:
`npm run refresh:deals -- --fixtures` / `npm run refresh:classification --
--fixtures`.
Since issue #132 the enrichment coverage gates are **inverted to
shipped-superset-of-enrichment with pending reports**: deals records,
classification entries, and modalities are asserted as subsets of the
Snapshot, and a snapshot model missing enrichment ships core-only with a
visible pending note — never an exit-1. `refresh:deals` and
`refresh:classification` log pending reports (`deals pending —`,
`classification pending`) and exit 0. `--allow-partial` remains an accepted
no-op. The pinned models-page slug map (`SLUG_TO_SNAPSHOT_ID`) is drift, not
a gate: a map value upstream has renamed away, a key with no live page row,
or a page slug the map lacks (docs-ahead) is a `slug map pending —` report
surfaced in the refresh log and the refresh-PR body, never an exit-1 — the
2026-09-19/20 cron went red asserting a stale pinned id. The shape gate
stays: the RSC `reasoning` flag is required on
consumed slug records — upstream renaming or dropping it is a loud
failure, never a silent default-to-non-reasoning (see ADR-0006). Only two
loud failure classes survive anywhere: an unshippable ship-bar row after
the full enrichment ladder (issue #132; the plan rows share the class —
table → pin → carried-forward, #229) and a parser shape change in any
source. The refresh scripts' subset checks stay in lockstep with the
fixtures (see `scripts/check-deals-coverage.mjs` and
`tests/deals-coverage.test.ts`).

## Architecture

- **Four hosts; the first two have the config files.** The server host reads `opencode.json`
  (`src/plugin/index.ts`, package export `"."`) and has two flavours — OpenCode
  v1 calls the default export's `server()`, v2 calls its `setup(context)`; the
  TUI host reads `tui.json` (`src/rates-usage/tui.tsx`, package export `"./tui"` →
  `dist/tui.js`). The TUI host never reads `opencode.json` (verified, ADR-0004).
  The v1/v2 server halves are separate implementations of the same three
  capabilities — v2 does not translate v1 hooks (ADR-0010). The TUI host splits
  the same way and one default export carries both contracts: v1
  `{ id, tui(api) }` registering the snake_case `sidebar_content` slot off
  `options.cmd`, v2 `{ id, setup(context) }` claiming the dot-separated
  `"sidebar.content"` path off `settings.cmd`. A v1-only TUI module is rejected
  by v2 ("Invalid V2 TUI plugin module") and the sidebar silently disappears —
  `src/plugin/v2-tui-types.ts` mirrors the v2 TUI context, and
  `tests/tui-rates-usage-panel.test.ts` plus `tests/contract.test.ts` pin both halves.
  The Desktop host is the fourth (`src/rates-usage/gui/`, package export
  `"./gui-experimental"` → `dist/gui/plugin.toml`, ADR-0026; it supersedes
  ADR-0025's Electron `.cjs` bundle, which OpenCode Desktop 2.6 rejects): the
  export resolves to a Psychoscript manifest (`plugin.toml` with `id =
"commandcode"`, `contract = "1.22"`, `capabilities = ["server-rpc"]`) whose
  folder carries `init.js`, one esbuild CommonJS bundle (`scripts/build-gui.mjs`)
  that keeps the host-injected `@opencode/*` and `@rune/*` modules external and
  inlines the shared pure Rates & usage modules. The contract types are mirrored
  in `src/plugin/v2-gui-module.d.ts` (the `@opencode/plugin` package must NOT
  become a dependency — its `solid-js >=1.9.0` peer requirement is a shape
  dependency-pins.test.ts cannot model), the program type-checks via
  `tsconfig.gui.json` (excluded from the root program), and
  `tests/gui-panel.test.ts` evaluates the built entry the way the host does.
  The shared `usage.ts` token formatter must stay `Intl`-free (Psychoscript has
  no `Intl` global). `npm run build:gui` is esbuild — no bun.
- **`src/rates-usage/` is the excisable Rates & usage slice.** Deleting it plus the
  registration lines in `src/plugin/index.ts` (`enrichProvider`, `tools` and
  `rpc` in the v2 `setup`, `enrichCommandCodeModels` and `planSummaryTool` in
  the v1 `server`) leaves Core green. Keep the server barrel `src/rates-usage/index.ts`
  free of the TUI re-exports — exporting `tui.tsx` from it pulls
  `solid-js`/`@opentui` into the server bundle. Plan identity (`PlanId`,
  `normalizePlan`) is Core — `src/catalog/plans.ts` — because transport
  selection reads an explicit plan pin; Core never imports the slice
  (ADR-0011), enforced by `tests/contract.test.ts`. The v2 usage bridge
  (`registerUsageRpc` → the `rpc` extension in `src/plugin/v2.ts`) is the one
  server↔TUI channel of the slice: `src/rates-usage/usage-rpc.ts` must stay free of
  runtime host imports so both bundles can load it (ADR-0020).
- **Membership is layered at runtime (ADR-0024).** `src/plugin/catalog-sync.ts`
  is the only module that may name the catalog endpoint, and it is fire-and-forget
  from **both** startup hooks: the v1 `config` hook and the v2 `setup()`. Each
  host calls only its own (v1 never calls `setup`, v2 never calls `config`), so
  dropping either call silently freezes that host on the bundled Snapshot —
  `tests/plugin-registration.test.ts` (v1) and `tests/plugin-v2.test.ts` (v2) pin
  one each. Startup reads `src/catalog/catalog-cache.ts`
  (XDG cache, ~1 ms) and merges it over `MODEL_SNAPSHOT` as a **union** — a
  cached row may add or refresh, never remove, so a stale cache cannot hide a
  shipped model. Any cache defect degrades silently to the bundle, and the sync
  never rejects. Do not derive the catalog URL from `COMMANDCODE_API_BASE`
  (that is the transport base — mocks and proxies serve no `?view=client`);
  use `COMMANDCODE_CATALOG_URL`. `src/catalog/` must stay fetch-free.
  `tests/api-demotion.test.ts` pins all of this.
- **Never runtime-import `@opencode-ai/*` or `@opencode/*`.** `@opencode-ai/plugin`/`@opencode-ai/sdk`
  are optional peer deps: `opencode plugin <pkg>` installs them in `.opencode/`,
  not next to the plugin, so a runtime import fails to resolve at load and kills
  the whole plugin (no auto-registration, no `/connect`). The v2 host packages
  are worse: the v2 context is _injected_, so nothing needs them at all. Mirror
  their shapes in `src/plugin/v2-types.ts` and reference the v1 packages only via
  `import type`. Enforced by `tests/contract.test.ts` for both scopes.
- The v1 install command is `opencode plugin <pkg>` — **there is no `add`
  subcommand** on opencode 1.18+. v2 renamed it: `opencode plugin add <pkg>`
  (with `list`, `check`, `update`, and `remove` siblings) and writes the global
  `plugins` entry.

## Conventions

- Angular Conventional Commits; types/scopes in `CONTRIBUTING.md`.
- Use `CONTEXT.md` vocabulary (Model catalog, Snapshot, Auto-registration, Deals
  catalog, Rates & usage, Core, Display name); don't drift to the "avoid"
  synonyms listed there.
- **Docs split:** `README.md` is for users — install, connect, use, update,
  troubleshoot — and stays free of internals (no ADRs, no `src/…` paths, no
  config schema variants). Internals live in `docs/TECHNICAL.md`, linked from the
  README; design decisions stay in `docs/adr/`.

## Agent skills

### Releases

When the user asks to cut a release — "release", "bump to X", "tag vX.Y.Z" —
the `release` project skill (`.opencode/skills/release/`) is the trigger:
version bump + CHANGELOG entry + snapshot refresh + tag, then the pipeline
(`.github/workflows/release.yml`, ADR 0002) publishes to npm and creates the
GitHub Release.

### Issue tracker

Issues live in this repo's GitHub Issues, managed via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles map one-to-one to the label strings (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Spec and plan

Specs and plans live in GitHub Issues. Domain vocabulary lives in `CONTEXT.md`;
architectural decisions (including verified OpenCode loader behavior) live in
`docs/adr/`. When working on any issue, read the issue, `CONTEXT.md`, and any
ADRs touching the area first. If a ticket and an ADR disagree, note the
discrepancy in the ticket.
