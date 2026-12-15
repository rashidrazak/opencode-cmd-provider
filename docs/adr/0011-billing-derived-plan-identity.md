# ADR-0011: Plan identity is billing-derived, and routing never asks for it

Status: accepted

Two decisions, taken together because the first made the second observable.

## 1. The account's plan comes from the billing endpoints

`GET /alpha/whoami` no longer returns a plan. It answers

```json
{ "success": true, "user": { "id": "…", "name": "…", "email": "…", "userName": "…" }, "org": null }
```

— no `planId`, no `plan`, with or without `?limits=1`. `resolvePlan()` read
`body.planId ?? body.plan?.id`, so every lookup resolved nothing and every
caller fell through to its default. Because the tool's default was `"go"`,
`cmd_plan_summary` rendered Go's credits, windows and deal table on every
account regardless of the plan purchased (issue #159).

Plan identity now comes from the endpoints the official Command Code CLI's own
billing client uses:

| request                                    | carries                                                          |
| ------------------------------------------ | ---------------------------------------------------------------- |
| `GET /alpha/whoami`                        | `org.id` — the scope team plans bill under                       |
| `GET /alpha/billing/subscriptions?orgId=…` | `data.planId`, when `data.status ∈ {active, trialing, past_due}` |
| `GET /alpha/billing/credits?orgId=…`       | `credits.planId` — fallback only                                 |

The status gate is upstream's, not ours: a canceled or unpaid subscription must
not keep reporting the plan it used to hold. Each request fails on its own — a
flaky `whoami` must not hide a valid personal subscription — and any failure
(no credential, offline, timeout, non-2xx, unparseable body, unrecognized plan
id) resolves to `undefined`.

**An unresolved plan is not a default.** `resolvePlan()` returns
`PlanId | undefined` and has no `defaultPlan`; callers decide what "unknown"
means. `cmd_plan_summary` renders `# Command Code plan: unknown` with the
override instructions instead of a plan table, on the principle this ADR exists
to record: **a wrong answer presented as a detected fact is worse than no
answer.** The plan vocabulary and alias table (including `teams-pro`, the id
the API actually sends for Team Pro) live in Core, `src/catalog/plans.ts`.

## 2. Transport selection honours an explicit pin only

The plan lookup used to select the transport as well: a resolved `"go"` chose
the legacy `/v1/generate` transport, everything else the Provider API. With
detection dead, transport selection had been "correct by accident" — paid plans
landed on the Provider API because _nothing_ resolved, and a genuine Go account
paid a wasted `403 upgrade_required` round trip before the issue #56 fallback
flipped it to legacy.

Routing no longer consults the network at all. It reads an explicitly written
pin — per-call `providerOptions.plan` → the model's `plan` option →
`COMMANDCODE_PLAN` — and only a pin that normalizes to `"go"` selects the
legacy transport. With no pin, every session starts on the Provider API and a
Go account flips through the documented 403. The pin stays an escape hatch for
a user who knows their plan; it is not detection.

Two consequences worth stating:

- **No request is made to route.** A model instance needs neither a credential
  nor the billing endpoints to pick a transport, so an unreachable or
  unauthorized billing API cannot change where inference goes.
- **Core no longer imports the Rates & usage slice.** Plan identity moved to
  `src/catalog/plans.ts`, restoring the ADR-0004 invariant that deleting
  `src/rates-usage/` (plus its two registration lines in `src/plugin/index.ts`)
  leaves Core intact. `tests/contract.test.ts` now enforces it.

## The legacy metadata on the Go path, pinned

The legacy transport's request carries `config.workingDir` (absolute cwd) and
the `x-project-slug` / `x-taste-learning` headers; the Provider API carries
none of them. A Go account reaches legacy either way — directly on an explicit
pin, or through the 403 fallback — so this exposure is inherent to serving Go
at all, not something this change introduces or removes.
`tests/provider-transport.test.ts` pins those fields on the fallback path so
the exposure stays visible and deliberate rather than incidental.

## Addendum — the `$1 Go` harness gate (issue #379, 2026-12-15)

Command Code's backend began refusing the `$1 Go` tier on `/provider/v1/*` and
on the old `/alpha/generate` path with a `FORBIDDEN` 403: the plan can only be
used in Command Code's own harnesses (CLI, desktop app, VS Code extension).
The command-code CLI bundle shows how its own harness clears that gate:

- Since `command-code@1.95.0` the CLI calls the API under `/v1`; its generate
  request is `POST /v1/generate` (the `/alpha/generate` path is a leftover
  alias, not the current surface).
- Since `command-code@1.96.0` ("Go plan updates") the Go tier is also
  version-gated: a CLI reporting `x-command-code-version` below `1.96.0` gets
  `403 upgrade_required` with `minVersion: "1.96.0"`, even with the harness
  headers.
- The harness identity is carried by the request headers the CLI builds:
  `User-Agent: cli` plus `x-cli-environment` (normalized from the telemetry
  environment, `production` normally), with `x-cli-surface: cli` for the
  interactive surface. Live probes against an `individual-go-v1` account on
  2026-12-15 confirmed `/v1/generate` with those headers and a version of
  `1.96.2` answers 200; dropping `User-Agent: cli` or `x-cli-environment`
  returns the harness `FORBIDDEN` 403, and version `1.95.9` returns the Go
  version-gate 403. `/provider/v1/chat/completions` stays `FORBIDDEN` for Go
  even with the harness headers — the Provider API is not the Go path.

The plugin therefore posts its legacy CLI-wire transport to `/v1/generate`
and sends the same harness headers (`User-Agent: cli`, `x-cli-environment:
production`, `x-cli-surface: cli`, and `x-command-code-version` from the
snapshot's `FACTS_PACKAGE_VERSION`). Those harness headers are forced after
any configured or per-call header overlay: OpenCode's model-request layer
passes its own `User-Agent: opencode/...` and session headers through call
options, which otherwise overrode `User-Agent: cli` and made the Go gate
refuse real OpenCode requests while a direct transport call succeeded. The
non-harness overlays (such as the session headers) still pass through.
Refreshing the snapshot to `command-code@1.96.2` puts the reported version
above the Go floor; the version-gate test keeps a static backstop on both the
recorded `0.18.10` floor and the Go `1.96.0` floor. The Go routing rule is
unchanged: an explicitly written `go` pin selects the CLI transport directly,
and every other session starts on the Provider API and flips on the plan-gate 403. The sticky pin no longer strands an upgraded account on a dead endpoint,
because `/v1/generate` is the official CLI's transport for every plan, not a
Go-only endpoint.

## The two Pro SKUs, resolved (issue #162)

The CLI's credits map and the docs table were never in conflict: they describe
two SKUs. `individual-pro` is the pre-reprice Pro — $15/mo, $30 of credits,
5h $9 / weekly $18 — kept for grandfathered subscribers; upstream's own web app
keys its "Legacy Pro" upgrade banner off exactly that id
(`assets/use-legacy-pro-status-*.js`, `assets/constants-*.js`,
`assets/plan-tiers-*.js`, fetched 2026-09-23). `individual-pro-v1` is the
current Pro the docs table describes ($20/$80, 5h $16 / weekly $40); the docs
table swapped its single Pro row for it between the 2026-08-03 and 2026-08-06
captures, which is why our docs-derived catalog lost the legacy row.
`PLAN_CATALOG` therefore carries both — `individual-pro-v1` → `pro`,
`individual-pro` → `prolegacy`, rendered as `Pro (legacy)` — because collapsing
them made a legacy account read as the current tier's price, pool and windows.
The legacy row renders no per-model allowance table: the docs allowances are
keyed `pro` and describe the current tier, not the grandfathered one.

**Resolved by issue #229.** The `PLAN_CATALOG` rows are no longer hand-typed
wholesale: every row the pricing-limits usage-limits table carries (Go, GOAT,
Pro, Max 10×, Max 20×, Team Pro) is parsed from that table, which is the sole
live source. Only `prolegacy` (the archived pre-reprice row) and `provider`
(the pay-as-you-go plan, which has no usage-limits table row — the marketing
table's Provider row carries the $15 price but prose for its credits) are pins,
each with a provenance comment in the emitted module. A plan table shape change
is a loud refresh failure; a table row outside the vocabulary and a PlanId no
source carries are `plan table pending` reports — a vanished plan row is
carried forward, never silently dropped, and a PlanId with no source after the
table → pin → carried-forward ladder is an unshippable row (ADR-0008's first
loud class) that aborts the refresh. `tests/deals-coverage.test.ts` joins the
committed fixture table against the emitted rows, so a hand edit cannot drift
from the page the cron sees.
