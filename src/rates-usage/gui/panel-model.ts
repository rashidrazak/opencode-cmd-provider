// src/rates-usage/gui/panel-model.ts — the desktop panel's visibility gate and
// model resolution for the Rune desktop host (OpenCode Desktop 2.6+, contract
// 1.22, ADR-0026).
//
// The desktop app's `Sessions.Get` record carries the session's selected model
// as `providerId` / `modelId`; the model's `cmd` enrichment payload and cost
// tiers live on the server's model catalog, read through `Server.Resource`
// (`GET /api/model`, whose records carry `settings.cmd` and `cost` exactly as
// the v2 TUI's data store did). The resource is read with `items: true` so the
// host splits the list into per-model JSON strings off the UI thread; only the
// selected model's record is parsed here. `modelFromResource` maps the record
// onto the shared `V2PanelModel` slice and funnels through
// `selectedCommandCodeModel` — the same gate every host uses — so a non-Command
// Code selection resolves to `undefined` (no panel) and a Command Code
// selection the catalog does not list yet resolves to `{}` (the full all-N/A
// row set).
import {
  selectedCommandCodeModel,
  type V2ModelCandidate,
  type V2PanelModel,
} from "../panel-rows.js"

/** The provider id the panel is gated to (the registered Command Code provider). */
const PROVIDER_ID = "commandcode"

/** The session slice the gate and lookup read. */
export interface DesktopSessionModel {
  readonly providerId?: string | undefined
  readonly modelId?: string | undefined
}

/**
 * The panel's visibility gate: true while the session's selected model is a
 * Command Code one. Shared by the panel's `enabled` callback (which gates the
 * tab and its built-in + menu launcher together) and the palette command's
 * `enabled` callback so everything appears and disappears together.
 */
export function isCommandCodeSession(
  session: DesktopSessionModel | null | undefined,
): session is DesktopSessionModel & { readonly providerId: "commandcode" } {
  return session != null && session.providerId === PROVIDER_ID
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

/** Normalizes one `/api/model` record onto the shared candidate slice. */
function candidateFrom(record: Record<string, unknown> | undefined): V2ModelCandidate | undefined {
  if (record === undefined) return undefined
  const providerID = record["providerID"]
  const id = typeof record["id"] === "string" ? record["id"] : record["modelID"]
  if (typeof providerID !== "string" || typeof id !== "string") return undefined
  const settings = asRecord(record["settings"])
  const cost = Array.isArray(record["cost"])
    ? (record["cost"] as V2ModelCandidate["cost"])
    : undefined
  return { id, providerID, settings, cost }
}

/**
 * Extracts the model candidates from a `GET /api/model` answer
 * (`{ data: [...] }`). Malformed entries are skipped, and a non-array answer
 * reads as "no catalog yet" (undefined → all-N/A fallback for a Command Code
 * selection).
 */
export function catalogCandidates(json: unknown): V2ModelCandidate[] | undefined {
  const data = asRecord(json)?.["data"]
  if (!Array.isArray(data)) return undefined
  const candidates: V2ModelCandidate[] = []
  for (const raw of data) {
    const candidate = candidateFrom(asRecord(raw))
    if (candidate !== undefined) candidates.push(candidate)
  }
  return candidates
}

/** One `items: true` resource entry: the host splits the list's JSON strings. */
export interface CatalogResourceItem {
  readonly id?: unknown
  readonly text?: unknown
}

/**
 * The model candidates from a `items: true` resource read: only entries whose
 * item id matches the selected model id are JSON-parsed (the host attaches no
 * provider to an item, so a matching id from another provider is filtered by
 * `selectedCommandCodeModel`).
 */
export function catalogItemCandidates(
  items: readonly CatalogResourceItem[] | undefined,
  modelId: string,
): V2ModelCandidate[] | undefined {
  if (items === undefined) return undefined
  const candidates: V2ModelCandidate[] = []
  for (const item of items) {
    if (item == null || item.id !== modelId) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(String(item.text ?? ""))
    } catch {
      continue
    }
    const candidate = candidateFrom(asRecord(parsed))
    if (candidate !== undefined) candidates.push(candidate)
  }
  return candidates
}

/** The shape of the `Server.Resource` answer the panel reads. */
export interface ModelCatalogResource {
  readonly json?: unknown
  readonly items?: readonly CatalogResourceItem[]
}

/**
 * The panel model slice for a session from the `/api/model` resource:
 * `undefined` for a non-Command Code selection (panel hidden), `{}` for a
 * Command Code selection the catalog does not resolve yet (full all-N/A rows),
 * else the resolved record's `settings`/`cost`. Prefers the `items` split read
 * and falls back to a plain `json` answer (the tests' shape).
 */
export function modelFromCatalog(
  resource: ModelCatalogResource | undefined,
  session: DesktopSessionModel | null | undefined,
): V2PanelModel | undefined {
  if (!isCommandCodeSession(session)) return undefined
  const selected = { id: session.modelId ?? "", providerID: session.providerId }
  const candidates = Array.isArray(resource?.items)
    ? catalogItemCandidates(resource.items, selected.id)
    : catalogCandidates(resource?.json)
  return selectedCommandCodeModel(selected, candidates)
}
