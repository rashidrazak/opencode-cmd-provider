// src/provider/reasoning.ts — reasoning-effort metadata tables (PLAN #5 Part A,
// port of pi's models.ts:67-150). Reasoning metadata comes from the
// generated catalog facts (`src/catalog/facts.ts`, the efforts table) and
// the generated classification module (`src/catalog/classification.ts`,
// the per-model capability flag the docs' RSC records carry). There is no
// hand-maintained reasoning set: classification is **derived** (ADR-0006) —
//   reasoning-without-efforts = capability flag true AND no efforts entry;
//   isReasoningModel          = has an efforts entry OR capability flag true.
// The only human seam is the classification override map baked into the
// generated module at refresh time.

import { MODEL_EFFORTS as GENERATED_MODEL_EFFORTS } from "../catalog/facts.js"
import { MODEL_REASONING_CAPABILITY } from "../catalog/classification.js"

/**
 * Models omitted here let Command Code choose their reasoning depth.
 */
// facts.ts types MODEL_EFFORTS values as `readonly string[]`, wider than the
// local `CommandCodeReasoningEffort` union ("minimal" | "low" | ... | "max"),
// so a literal `export { MODEL_EFFORTS }` fails typecheck where
// `ThinkingMetadata` uses the union. The cast assumes every effort string the
// generated catalog emits is a valid `PiThinkingLevel` (the catalog's reasoning
// column is constrained to those levels; the release gate catches drift). Do
// NOT "simplify" this back to a direct re-export — it breaks the build.
export const MODEL_EFFORTS: Readonly<Record<string, readonly CommandCodeReasoningEffort[]>> =
  GENERATED_MODEL_EFFORTS as Readonly<Record<string, readonly CommandCodeReasoningEffort[]>>

/**
 * Runtime additions to the bundled efforts table — rows a live Catalog cache
 * added or refreshed (ADR-0024). A model launched between package releases has
 * no entry in the generated `MODEL_EFFORTS`, so without this its efforts list
 * (which the cached row carries as a ship-bar field) would be ignored by model
 * registration and the request path: the model would advertise no reasoning or
 * variants and an explicit `reasoning_effort` would be dropped. The bundled
 * table remains the floor; a cached non-empty list wins for its id.
 */
const RUNTIME_MODEL_EFFORTS = new Map<string, readonly CommandCodeReasoningEffort[]>()

export interface CatalogEffortsRow {
  id: string
  efforts: readonly string[] | null
}

export type PiThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
type CommandCodeReasoningEffort = Exclude<PiThinkingLevel, "off">

/**
 * The advertised effort levels of one catalog row: `off` is a thinking-ladder
 * rung, never an advertised variant (ADR-0019); an empty list means the model
 * exposes no explicit efforts. Shared by startup registration and model
 * registration so both halves filter the row's list identically.
 */
export function normalizeCatalogEfforts(
  efforts: readonly string[] | null | undefined,
): readonly CommandCodeReasoningEffort[] | undefined {
  if (!efforts) return undefined
  const normalized = efforts.filter((level) => level !== "off")
  return normalized.length > 0 ? (normalized as readonly CommandCodeReasoningEffort[]) : undefined
}

/**
 * Registers the complete set of catalog rows a session sees. Each call
 * replaces the previous registration (both startup hooks pass the merged
 * Snapshot + Catalog cache rows), so a cached-only model that disappears on a
 * later reload cannot leave a stale override behind. A row with a non-empty
 * `efforts` list overrides the bundled table for its id; a row without one
 * leaves the bundled table as the floor.
 */
export function registerCatalogModelEfforts(rows: readonly CatalogEffortsRow[]): void {
  RUNTIME_MODEL_EFFORTS.clear()
  for (const row of rows) {
    const efforts = normalizeCatalogEfforts(row.efforts)
    if (efforts) RUNTIME_MODEL_EFFORTS.set(row.id, efforts)
  }
}

/** One model's effective efforts: the runtime catalog row first, then the bundle. */
function effortsForModel(modelId: string): readonly CommandCodeReasoningEffort[] | undefined {
  return RUNTIME_MODEL_EFFORTS.get(modelId) ?? MODEL_EFFORTS[modelId]
}

/**
 * Derives the reasoning-without-efforts set from a capability map and an
 * efforts table: a model is reasoning-capable without explicit efforts
 * when upstream's capability flag is true AND the facts carry no efforts
 * entry for it. Efforts precedence holds by construction — an efforts
 * model never appears in this set, so the "a model is classified exactly
 * once" invariant is true by construction rather than asserted after
 * regeneration (spec #108 / issue #111). Exported for the derivation
 * checks; the runtime consumes the derived REASONING_MODELS below.
 */
export function deriveReasoningWithoutEfforts(
  capability: Readonly<Record<string, boolean>>,
  efforts: Readonly<Record<string, readonly string[]>>,
): ReadonlySet<string> {
  return new Set(
    Object.entries(capability)
      .filter(([id, flag]) => flag === true && efforts[id] === undefined)
      .map(([id]) => id),
  )
}

/**
 * Models Command Code advertises as reasoning-capable without exposing
 * explicit effort levels (Command Code chooses the reasoning depth). These
 * advertise `reasoning: true` in opencode but never generate `variants`.
 *
 * Derived from the generated classification module + the generated efforts
 * facts — upstream data is the source of truth, so upstream classification
 * changes land on the next catalog refresh with zero human edits.
 */
export const REASONING_MODELS: ReadonlySet<string> = deriveReasoningWithoutEfforts(
  MODEL_REASONING_CAPABILITY,
  GENERATED_MODEL_EFFORTS,
)

const PI_THINKING_LEVELS: readonly PiThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]

export interface ThinkingMetadata {
  thinkingLevelMap: Partial<Record<PiThinkingLevel, string | null>>
  thinking: {
    mode: "effort"
    effortMap: Partial<Record<CommandCodeReasoningEffort, string>>
    efforts: readonly CommandCodeReasoningEffort[]
  }
}

export function thinkingMetadataForModel(modelId: string): ThinkingMetadata | undefined {
  const efforts = effortsForModel(modelId)
  if (!efforts) return undefined
  const thinkingLevelMap: Partial<Record<PiThinkingLevel, string | null>> = {}
  for (const level of PI_THINKING_LEVELS) {
    if (level === "off") continue
    thinkingLevelMap[level] = efforts.includes(level) ? level : null
  }
  return {
    thinkingLevelMap,
    thinking: {
      mode: "effort",
      effortMap: Object.fromEntries(efforts.map((effort) => [effort, effort])),
      efforts,
    },
  }
}

/**
 * A model is reasoning-capable when it has an explicit efforts entry OR
 * upstream's capability flag is true. Derived entirely from the generated
 * catalogs — no hand-maintained set remains.
 */
export function isReasoningModel(modelId: string): boolean {
  return effortsForModel(modelId) !== undefined || REASONING_MODELS.has(modelId)
}

/**
 * opencode model `variants` for the Command Code model: one entry per supported
 * reasoning effort, keyed by the effort name. Each variant carries
 * `{ reasoningEffort: effort }`, which opencode merges into the request
 * `providerOptions` when the user cycles reasoning with `ctrl+t`. Without a
 * non-empty `variants` map (and `capabilities.reasoning: true`), opencode has
 * nothing to cycle and the effort is never surfaced.
 */
export function reasoningVariantsForModel(
  modelId: string,
): Record<string, { reasoningEffort: string }> | undefined {
  const efforts = effortsForModel(modelId)
  if (!efforts) return undefined
  return Object.fromEntries(efforts.map((effort) => [effort, { reasoningEffort: effort }]))
}

export function mappedReasoningEffort(
  model: { reasoning: boolean; thinkingLevelMap?: Partial<Record<PiThinkingLevel, string | null>> },
  options?: { reasoning?: string },
): string | undefined {
  const level = options?.reasoning
  if (!level || level === "off" || !model.reasoning) return undefined
  const mapped = model.thinkingLevelMap?.[level as PiThinkingLevel]
  if (typeof mapped === "string" && mapped !== "off") return mapped
  return snapToNearestAdvertisedLevel(level, model.thinkingLevelMap)
}

/**
 * A requested effort the model does not advertise snaps to the nearest
 * advertised level on the thinking ladder, ties upward (ADR-0019). The
 * families advertise different vocabularies — Qwen 3.8 tops out at `xhigh`
 * and skips `high`, DeepSeek V4 and GLM stop at `max` and skip `medium` — so
 * a host-wide effort setting inevitably misses some models' sets, and
 * dropping it left the provider's default depth in charge of a request the
 * user explicitly asked to make deeper or shallower.
 *
 * The snap is request-path only: `thinkingLevelMap` metadata and the variant
 * cycle keep advertising exactly the levels the model supports, so the host
 * UI surface is unchanged. `off` never reaches here (it means "send no
 * effort"), a string that is not a ladder level at all stays dropped rather
 * than guessed, and a model with no advertised levels (reasoning without
 * efforts) still sends nothing and lets Command Code choose the depth.
 */
function snapToNearestAdvertisedLevel(
  level: string,
  thinkingLevelMap: Partial<Record<PiThinkingLevel, string | null>> | undefined,
): string | undefined {
  const requestedIndex = PI_THINKING_LEVELS.indexOf(level as PiThinkingLevel)
  if (requestedIndex < 0) return undefined
  let best: PiThinkingLevel | undefined
  let bestDistance = Number.MAX_SAFE_INTEGER
  for (const candidate of PI_THINKING_LEVELS) {
    if (candidate === "off") continue
    const mapped = thinkingLevelMap?.[candidate]
    if (typeof mapped !== "string" || mapped === "off") continue
    const distance = Math.abs(PI_THINKING_LEVELS.indexOf(candidate) - requestedIndex)
    // Ties snap upward: `high` on a model that skips it gets `xhigh`, not
    // `medium` — the request asked for that much thinking.
    if (
      distance < bestDistance ||
      (distance === bestDistance &&
        best !== undefined &&
        PI_THINKING_LEVELS.indexOf(candidate) > PI_THINKING_LEVELS.indexOf(best))
    ) {
      best = candidate
      bestDistance = distance
    }
  }
  const snapped = best === undefined ? undefined : thinkingLevelMap?.[best]
  return typeof snapped === "string" ? snapped : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

/**
 * Resolves the user's requested reasoning effort from AI SDK v3 call
 * providerOptions. The v3 shape namespaces options per provider
 * (`{ commandcode: { reasoningEffort } }`), but some runtimes pass the
 * effort at the top level — accept both. Without this, opencode's
 * `reasoningEffort` agent setting is silently dropped and the API falls
 * back to its default reasoning depth.
 */
export function resolveProviderReasoning(
  providerOptions: unknown,
  providerId: string,
): string | undefined {
  if (!isRecord(providerOptions)) return undefined
  const topLevel =
    stringValue(providerOptions.reasoning) ?? stringValue(providerOptions.reasoningEffort)
  if (topLevel) return topLevel
  const namespaced = providerOptions[providerId]
  if (isRecord(namespaced)) {
    return stringValue(namespaced.reasoning) ?? stringValue(namespaced.reasoningEffort)
  }
  return undefined
}
