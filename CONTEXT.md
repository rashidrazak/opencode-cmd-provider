# opencode-cmd-provider

Plugin + provider package that lets OpenCode use Command Code as a model provider.

## Language

**Model catalog**:
The list of models Command Code offers, as served by the catalog endpoint's client view (`GET /provider/v1/models?view=client`) — the only source that decides which models ship since ADR-0024; every non-`hidden` record ships. The `hidden` flag is upstream's own "do not offer this" marker (free variants, retired aliases, stealth previews). The npm package's `models.md` is a rendering of this catalog's non-`hidden` rows and is no longer read.
_Avoid_: models list, model endpoint, offerings

**Membership**:
Which models the Model catalog carries — the set of records that ship. Purely structural: it is never a subscription, plan, or account status (those are Plan identity and Rates & usage). A model is either a member of the catalog or absent from it; enrichment is separate and may be missing for a member without affecting membership.
_Avoid_: subscription, entitlement, plan status, model list

**Snapshot**:
A copy of the Model catalog bundled inside the plugin package, each row carrying its ship-bar fields (id, name, context length, costs, efforts); the guaranteed runtime source of truth for which Command Code models exist, and the floor under the Catalog cache.
_Avoid_: embedded catalog, static catalog, shipped list

**Catalog cache**:
The last Model catalog the plugin's background fetch accepted, on disk (`$XDG_CACHE_HOME/opencode-cmd-provider/models.json`). Read at startup (~1 ms) so the network is never on the startup path; the fetch that refreshes it runs behind registration for the next start. Merged as a **union** with the Snapshot — it may add or refresh rows, never remove one — and any defect degrades silently to the Snapshot (ADR-0024). Cached rows' `efforts` also feed runtime reasoning registration and request-path metadata on both Hosts.
_Avoid_: membership cache, model cache, catalog file, disk snapshot

**Auto-registration**:
The plugin making the `commandcode` provider and its models available to OpenCode without the user declaring them in `opencode.json`.
_Avoid_: config injection, zero-config, self-registration

**Provider specifier**:
The npm specifier Auto-registration registers for the `commandcode` provider
(`provider.commandcode.npm`): this package's own name plus the exact version of
the running plugin (e.g. `opencode-cmd-provider@1.7.4`), so OpenCode's
specifier-keyed package cache can never install a runtime provider from a
different release than the plugin that registered it. The bare package name is
the fallback when the version cannot be read; a user-declared value always
wins. On OpenCode v2 the same specifier is registered as the provider's
`package`, carrying v2's `aisdk:` prefix — v2's marker that a plugin supplies
the runtime SDK. See ADR-0009 and ADR-0010.
_Avoid_: npm field, provider package, version pin

**Host**:
An OpenCode process that loads the plugin: **v1** (the 1.18.x line, which calls
the default export's `server()` and consumes the returned hook map) or **v2**
(the 2.0.x line, which calls `setup(context)` and registers transforms). One
default export serves both; each Host reads only its own key, and the two
halves are independent implementations of the same capabilities rather than one
translating the other. The **TUI Host** is neither — it loads the `./tui` export
— and it splits the same way: v1 reads `{ id, tui(api) }` and renders the
snake_case `sidebar_content` slot, v2 reads `{ id, setup(context) }` and claims
the dot-separated `"sidebar.content"` path, reading the `cmd` payload from
`settings.cmd` rather than `options.cmd`. The **Desktop Host** (the OpenCode
desktop app, 2.6+) is the fourth: it resolves the `./gui-experimental` export
to a Psychoscript `plugin.toml` manifest whose folder carries the window entry
(`init.js`), injected with the host's `@opencode/plugin` and `@opencode/ui`
modules, and contributes the side-panel tab (with its own + menu launcher) and
palette command through `plugin.defineWindow` (declaring the `server-rpc`
capability for the usage bridge). See ADR-0010 and ADR-0026.
_Avoid_: version, runtime, platform, shim

**Declared models**:
Models the user explicitly lists under `provider.commandcode.models` in `opencode.json` (v2: `providers.commandcode.models`), taking precedence over snapshot models.
_Avoid_: user models, custom models, overrides

**Catalog refresh**:
Updating the snapshot to match the Model catalog (the catalog endpoint); a record upstream drops prunes the snapshot immediately. Happens on plugin release, never at runtime — the _runtime_ path only reads the Catalog cache, which is a separate and purely non-blocking concern (ADR-0024).
_Avoid_: model sync, catalog update, live refresh

**Core**:
`provider.commandcode` auto-registration (v1: snapshot → `provider.commandcode.models`; v2: the same Snapshot → catalog `Model.Info` records), configurable display-name prefix (default `[CMD]`), `COMMANDCODE_API_KEY` auth, and `provider/*` streaming. Rates & usage is not part of core.
_Avoid_: base provider, essential plugin

**Deals catalog**:
Per-model pricing intelligence extracted from the Command Code docs' React
Server Components (RSC) stream (`pricing-limits`, `plans/goat`, `plans/pro`
pages with an `rsc: 1` header): tier (`Open Source`/`Premium`),
benchmarks (intelligence, tok/s), deal discounts (`was`/`now` rates), peak/off-peak
rates, context-window rate bands, and GOAT/Pro monthly allowances. Bundled in
`src/rates-usage/catalog.ts`
and regenerated via `npm run refresh:deals` (live, with 5xx/network fallback
to the committed `tests/fixtures/rsc-*.txt` fixtures and loud 4xx failure;
offline via `-- --fixtures`).
Deals are a **subset of the shipped catalog** (issue #132): a snapshot model with no
RSC/deals record ships core-only — enrichment skipped, a `deals pending —`
report logged, never an exit-1. The fixtures are re-captured on every
`npm run refresh` and by the daily catalog-refresh cron so they stay in sync
with the snapshot.
`PLAN_CATALOG` (per-plan price, credits and windows) is parsed from the same
`pricing-limits` RSC's usage-limits table; only `prolegacy` and `provider`
are explicit pins, and a plan the table adds or drops is a `plan table
pending —` report, never a silent row drop (issue #229).
_Avoid_: pricing table, deal feed

**Rates & usage**:
The Deals catalog plus its enrichment (v1: `model.options.cmd`, `context_over_200k` cost; v2: `settings.cmd`, a 200k context cost tier), the live usage snapshot, and their surfaces: the TUI sidebar panel, the desktop app's side-panel tab and the `cmd_plan_summary` tool. A single excisable slice — removing it leaves core byte-identical.
_Avoid_: deals intelligence, deals feature, pricing UI

**Rates & usage panel**:
The Command Code section of the session sidebar: the selected model's bundled rates, allowances, deals and benchmarks plus the account's live usage, in five user-orderable segments; configured from the `/cmd-rates-usage` dialog on the TUI. The **Desktop Host** renders the same rows from the same composition (`panel-rows.ts`) as a side-panel tab in the desktop app, with the palette command and the panel's built-in + menu launcher (all gated to Command Code sessions) — the fixed default layout there (every segment, no dialog). See ADR-0022 and ADR-0026.
_Avoid_: deals panel, deals sidebar, sidebar deals

**Sidebar layout**:
The per-machine user choice of which sidebar segments render and in which order, set from the `/cmd-rates-usage` dialog (`Show, hide and reorder sidebar content`) and persisted host-side (v1 `api.kv`, v2 `ctx.storage.store`) — never part of `opencode.json` or `tui.json` configuration. Normalized on every read, so a value written by another release cannot crash the panel or hide a segment. Desktop windows render the fixed default layout; the segment dialog is terminal-only. See issue #253 and ADR-0022.
_Avoid_: panel config, segment settings, panel preferences

**Plan identity**:
The Command Code plan an account holds (Go, GOAT, Pro, Pro (legacy), Max 10×,
Max 20×, Team Pro, Provider), resolved from an explicit pin (the `plan` tool
argument,
`COMMANDCODE_PLAN`, a per-call provider option) or from the account's billing
subscription, and **unknown** when neither resolves — never a default. Pro is
two SKUs: the current `individual-pro-v1` renders as Pro, while the
grandfathered, pre-reprice `individual-pro` renders as Pro (legacy) with its own
price, credits and windows (issue #162). The
vocabulary and alias table live in Core (`src/catalog/plans.ts`); transport
selection reads only the explicit pin, so a Go account reaches the legacy CLI
transport (`/v1/generate`) through the plan-gate `403` fallback — the
documented `upgrade_required` envelope or the live `/messages` plan phrasing
without a code — and a stale-client version gate never counts as one
(ADR-0011). That transport identifies as the Command Code CLI harness
(`User-Agent: cli`, `x-cli-environment`, `x-cli-surface`, and the snapshot's
`x-command-code-version`, at least 1.96.0 for Go) because the `$1 Go` tier is
restricted to Command Code's own harnesses. A plan
summary also renders its **provenance**: the account the lookup answered for and
the credential rung behind it (Host connection, `COMMANDCODE_API_KEY`, legacy
file, or the pin), so a wrong-account answer is visible (ADR-0017).
_Avoid_: plan detection default, detected-guess plan

**Classification**:
The per-model reasoning capability (reasoning-capable or not, and whether
with explicit efforts), derived any-true-wins across the catalog record's
`reasoningEfforts` list, the `reasoning` flag on the docs' RSC slug records,
and the models page Caps Reasoning bit, and generated into
`src/catalog/classification.ts`;
the runtime's reasoning metadata derives from it. Models with no evidence
anywhere ship in the visible `classification pending` bucket and behave as
non-reasoning until evidence arrives. Human input is limited to the
classification override map — used only when upstream's own surfaces
contradict each other, every entry carrying a written justification,
rendered into the refresh PR body. See ADR-0006 and ADR-0008.
_Avoid_: reasoning set, hand classification, capability set

**Capability facts**:
The generated per-model capability data for the Snapshot rows — reasoning
efforts, per-1M-token rates, and input modalities read from the catalog
record (a missing `pricing` block resolved through the ordered enrichment
ladders, each row carrying its provenance) — bundled in
`src/catalog/facts.ts` and regenerated via `npm run refresh:snapshot`. Classification is deliberately not a
capability fact: it is derived any-true-wins across three evidence
channels (see Classification), not parsed from the npm package alone.
_Avoid_: model metadata, feature flags, model config

**Enrichment source**:
The docs' RSC slug records, the Command Code models page, and the plain
listing endpoint (`/provider/v1/models`, the thin shape): supportive data
that fills gaps and confirms facts but never decides which models ship,
never wins a ship-bar field, and never gates the refresh. Missing
enrichment degrades to a visible pending fallback (never a failure); a
shipped row always traces to one row of the source-authority table (see
ADR-0008, amended by ADR-0024).
_Avoid_: fallback source, secondary catalog, metadata feed

**Release**:
A versioned publication of the package: a git tag `vX.Y.Z` matching the `package.json` version, a GitHub Release, and an npm publish. The catalog snapshot is regenerated before every release — a release never ships a stale snapshot.
_Avoid_: publish, deploy, ship (when meaning the whole publication)

**Display name**:
The name shown for a model in OpenCode's picker: the raw catalog name with the configurable display prefix (default `[CMD]`, e.g. `[CMD] Claude Sonnet 5`; `provider.commandcode.options.display_prefix` overrides it, empty string disables).
_Avoid_: label, model name, pretty name
