// scripts/parse-models-page.mjs — the Command Code models page index parser
// (issue #131). The models page (`https://commandcode.ai/models`) is an
// **enrichment source** since the models.md-primary flip (issue #130): it
// never decides which models ship and never wins a ship-bar field. Its
// outputs are:
//
//   - per-row display rates (Input/Output/Cache read/Cache write) — the
//     cost ladder may consult these when models.md's price cell is missing
//     (issue #132);
//   - the coarse Context string (display-level, e.g. "1M", "1.1M", "262K");
//     the Snapshot's precise decimal parse is models.md's job (#130);
//   - the Caps capability bits (Text input / Vision / Reasoning) — feed the
//     reasoning any-true-wins derivation and the modalities fallback ladder
//     (issue #132);
//   - the per-row slug list, joined to the shipped Snapshot rows via the pinned
//     slug-to-id map below (date-suffixed and vendor-prefixed ids resolve;
//     an unmapped slug fails loudly — a shape change needs parser work).
//
// Rate-cell footnote markers (the `+N` context-price-band buttons) strip at
// parse time; their presence emits a banded-pricing verification note routed
// through the existing peak/off-peak and over-context fields (no second band
// parser is built — the bands stay in the RSC path, issue #129).
//
// Cell grammar (verified against the live page 2026-12-15; upstream dropped
// the Tok/s column between the 2026-09-26 and 2026-09-28 captures, dropped
// the Intelligence column by 2026-11-18, and restored it by 2026-12-15 — so
// an active row is 8 cells again, while the 7-cell layout remains accepted).
// Retired/ended models render as a 5-cell history row (verified live
// 2026-12-04):
//   - header (8-cell): Model | Context | Intelligence | Input | Output |
//     Cache read | Cache write | Caps (the 7-cell layout omits Intelligence,
//     with the rates and Caps one cell left)
//   - history row: Model | Context | served span | status badge | successor
//     link or "—" — no rates and no Caps cell, so it carries no enrichment
//     and is skipped (never an error). Matched structurally below so a
//     genuine active-row column drop still fails loudly.
//   - name cell: `<a href="/models/<slug>">Name</a>` — extract the clean
//     display name from the link text ONLY (discount badges, off-peak
//     notes and deal markers live in sibling elements of the cell and are
//     not part of the model's name);
//   - context cell: bare text like `1M`, `1.1M`, `262K`, `256K`, `200K`,
//     `400K`, `500K` (no "—" on the live page today);
//   - price cells: `$1.50`, `Free`, `—` (cache-write often —), a struck
//     list-price + new price for deals (`<s>$0.60</s>$0.30`), a struck
//     list-price in front of `Free` (`<s>$0.042</s>Free`, the Jev Free deal
//     live shape), and an optional band button `+N` whose `aria-label` is
//     `<Name>: N context price bands`;
//   - caps cell: a button with `aria-label="Capabilities: …"` listing the
//     capability tokens. The four known combinations are exactly the
//     present/absent subsets of {Text input, Vision, Reasoning}; a fifth
//     token fails loudly (shape-pinned).

// The four known Caps label tokens. Shape-pinned: an upstream fifth label
// (e.g. "Audio input" or "Video") must be a loud failure, never a silently
// ignored capability.
const KNOWN_CAPS = new Set(["Text input", "Vision", "Reasoning"])

/** Parses a "Capabilities: Text input, Vision, Reasoning" aria-label. */
export function parseCapsLabel(label) {
  const trimmed = String(label).trim()
  const prefix = "Capabilities: "
  if (!trimmed.startsWith(prefix)) {
    throw new Error(`could not parse caps cell: expected "Capabilities: …", got "${trimmed}"`)
  }
  const tokens = trimmed
    .slice(prefix.length)
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token.length > 0)
  if (tokens.length === 0) {
    throw new Error(
      `could not parse caps cell: no capability tokens in "${label}" (shape-pinned to {Text input, Vision, Reasoning})`,
    )
  }
  for (const token of tokens) {
    if (!KNOWN_CAPS.has(token)) {
      throw new Error(
        `could not parse caps cell: unknown capability "${token}" (shape-pinned to {Text input, Vision, Reasoning})`,
      )
    }
  }
  const has = (token) => tokens.includes(token)
  return { text: has("Text input"), vision: has("Vision"), reasoning: has("Reasoning") }
}

/**
 * Strips a rate cell into { price, crossed }. `banded` is decided by the
 * caller via the presence of a `context price bands` aria-label. A struck
 * list price (`<s>$0.60</s>`, or a struck price in front of `Free`) is
 * returned as `crossed` so callers can emit a deal note; the new price is
 * `price`.
 */
export function parseRateCell(cell) {
  const trimmed = String(cell).trim()
  // A missing cell ("—", possibly wrapped in a muted span) is null.
  const textOnly = cleanText(trimmed)
  if (textOnly === "—" || textOnly === "-" || textOnly === "") {
    return { price: null, crossed: null }
  }
  if (/^free$/i.test(textOnly)) return { price: 0, crossed: null }
  const struck = trimmed.match(/<s[^>]*>([\s\S]*?)<\/s>/i)
  const crossed = struck ? cleanText(struck[1]) : null
  const withoutStruck = trimmed.replace(/<s[^>]*>[\s\S]*?<\/s>/i, "")
  const text = cleanText(withoutStruck)
  // A struck list price can precede `Free` on a discounted free deal (live
  // shape 2026-09-22: `<s>$0.042</s>Free`). The current price is still zero;
  // the struck value is the crossed rate.
  if (/^free$/i.test(text)) return { price: 0, crossed }
  const match = text.match(/^\$([0-9.]+)(?:\s*\+\s*\d+)?$/)
  if (!match) {
    throw new Error(`could not parse rate cell "${trimmed}"`)
  }
  return { price: Number(match[1]), crossed }
}

const ROW_RE = /<tr[^>]*>([\s\S]*?)<\/tr>/gi
const CELL_RE = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi
const NAME_LINK_RE = /<a [^>]*href="\/(?:models|model)\/[^"]+"[^>]*>([\s\S]*?)<\/a>/i
const SLUG_RE = /href="\/(?:models|model)\/([^"]+)"/

function cleanText(cell) {
  return cell
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

/**
 * Recognizes the retired/ended-model history row shape (live 2026-12-04):
 * Model | Context | served span | status badge | successor link (or "—").
 * These rows carry no rates and no Caps cell — they are timeline history,
 * not enrichment — so `parseModelsPage` skips them. The match is structural
 * on purpose: a genuine active-row column drop (say, Caps disappearing
 * leaves `Model | Context | Input | Output | Cache read`) does not carry a
 * dated span + status badge and still falls through to the loud cell-count
 * failure. The status text itself is upstream-owned, so it is not pinned;
 * new status labels ("Revealed") must not go red.
 */
function isHistoryRow(cells) {
  if (cells.length !== 5) return false
  const context = cleanText(cells[1])
  const span = cleanText(cells[2])
  const status = cleanText(cells[3])
  const successor = cells[4]
  return (
    (context === "—" || context === "-" || /^[0-9.]+[KM]$/.test(context)) &&
    /[–-]/.test(span) &&
    /\b(?:19|20)\d{2}\b/.test(span) &&
    status.length > 0 &&
    (successor.includes('href="/models/') || cleanText(successor) === "—")
  )
}

/**
 * Parses the models page index table.
 *
 * @param {string} html
 * @returns {{ rows: Array<{name: string, slug: string, context: string|null, caps: {text: boolean, vision: boolean, reasoning: boolean}, rates: {input: number|null, output: number|null, cacheRead: number|null, cacheWrite: number|null}, banded: boolean, offPeak: boolean, crossed: {input: string|null, output: string|null}}>, notes: string[] }}
 *   `context` is the raw coarse Context string (null for "—"); `banded`
 *   is true when any price cell carried a context-price-band footnote
 *   marker; `offPeak` is true when the name cell carried an off-peak
 *   footnote marker; `notes` carries one verification note per footnoted
 *   row (banded and/or off-peak).
 */
export function parseModelsPage(html) {
  const table = html.match(/<table[^>]*>[\s\S]*?<\/table>/i)
  if (!table) throw new Error("could not parse models page: no table found")
  const rows = []
  const notes = []
  const historyRows = []
  let seenHeader = false
  for (const rowMatch of table[0].matchAll(ROW_RE)) {
    const cells = [...rowMatch[1].matchAll(CELL_RE)].map((c) => c[1])
    const nameCell = cells[0] ?? ""
    const href = nameCell.match(SLUG_RE)
    // The header row has no model link; every other row must.
    if (!href) {
      if (!seenHeader) {
        seenHeader = true
        continue
      }
      // A body row with no model link (or an over-short row) is a shape
      // change — loud, never a silent drop.
      throw new Error(
        `could not parse models page: a row after the header has no model link (${cleanText(nameCell).slice(0, 60) || "<empty name cell>"})`,
      )
    }
    const slug = href[1]
    const link = nameCell.match(NAME_LINK_RE)
    const name = link ? cleanText(link[1]) : cleanText(nameCell)
    if (cells.length < 7) {
      if (isHistoryRow(cells)) {
        historyRows.push({ name, slug })
        continue
      }
      throw new Error(
        `could not parse models page: row for "${cleanText(nameCell).slice(0, 60)}" has ${cells.length} cells, expected 7 or 8`,
      )
    }
    if (cells.length !== 7 && cells.length !== 8) {
      throw new Error(
        `could not parse models page: row for "${cleanText(nameCell).slice(0, 60)}" has ${cells.length} cells, expected 7 or 8`,
      )
    }
    const contextRaw = cleanText(cells[1])
    const context = contextRaw === "—" || contextRaw === "-" ? null : contextRaw
    // The active-row layouts share the same tail: four rate cells followed
    // by Caps; the 8-cell layout only inserts Intelligence before Input.
    const rateStart = cells.length - 5
    const capsLabel = cells[cells.length - 1].match(/aria-label="([^"]+)"/)?.[1]
    if (!capsLabel) {
      throw new Error(`could not parse models page: row ${name} has no caps aria-label`)
    }
    const caps = parseCapsLabel(capsLabel)
    const rates = { input: null, output: null, cacheRead: null, cacheWrite: null }
    const crossed = { input: null, output: null }
    let banded = false
    const COLUMNS = [
      [rateStart, "input"],
      [rateStart + 1, "output"],
      [rateStart + 2, "cacheRead"],
      [rateStart + 3, "cacheWrite"],
    ]
    for (const [index, key] of COLUMNS) {
      const parsed = parseRateCell(cells[index])
      rates[key] = parsed.price
      if (key === "input") crossed.input = parsed.crossed
      if (key === "output") crossed.output = parsed.crossed
      if (/context price bands/.test(cells[index])) banded = true
    }
    if (banded) {
      let bandLabel
      for (let index = rateStart; index < rateStart + 4; index++) {
        bandLabel = cells[index].match(/aria-label="([^"]*context price bands)"/)?.[1]
        if (bandLabel !== undefined) break
      }
      notes.push(
        `models-page: ${name} — banded pricing (${bandLabel ?? "footnote marker"}); base rate shipped, verify against RSC peak/off-peak and over-context fields`,
      )
    }
    // Peak/off-peak footnote marker (the DeepSeek V4 family live shape):
    // a name-cell button whose aria-label says the shown rate is the
    // off-peak rate. The footnote's presence is the marker — the actual
    // peak/off-peak fields live in the RSC records, so this emits a
    // verify-against-RSC note (no second band parser, issue #129).
    const offPeakNote = nameCell.match(/aria-label="(Off-peak[^"]+)"/)?.[1]
    if (offPeakNote) {
      notes.push(
        `models-page: ${name} — ${offPeakNote}; the shipped base rate is the off-peak rate, verify against RSC peak/off-peak fields`,
      )
    }
    rows.push({
      name,
      slug,
      context,
      caps,
      rates,
      banded,
      crossed,
      offPeak: offPeakNote !== undefined,
    })
  }
  if (historyRows.length > 0) {
    notes.push(
      `models-page: skipped ${historyRows.length} retired/history row(s) with no rates or Caps: ` +
        historyRows.map((row) => row.name).join(", "),
    )
  }
  if (rows.length === 0) {
    throw new Error("could not parse models page: no model rows found")
  }
  return { rows, notes }
}

/**
 * Pinned slug → Snapshot id join map (issue #131). The models page emits
 * hyphenated page slugs (`muse-spark-1-3`, `glm-5-3-flash`,
 * `qwen3-8-max-0902`) that don't match the Snapshot's vendor-prefixed or
 * date-suffixed ids (`meta/muse-spark-1.3`, `z-ai/glm-5.3-flash`,
 * `Qwen/Qwen3.8-Max-0902`). Keys are the page slugs (verified against the
 * live page 2026-09-05); values are the Snapshot ids. Every slug known at
 * pin time is listed — identity slugs (page form == Snapshot id) included —
 * so resolution never guesses: `slugToSnapshotId` throws on anything else.
 *
 * Both sides of an entry are upstream-owned, so upstream can move either one
 * out from under the pin — and drift is a *pending report*, never a silent
 * drop **and never a red suite** (spec #108): `slugMapPinReport` classifies
 * a stale value, a dangling key, and a docs-ahead slug for the refresh log
 * and the refresh-PR body. Callers decide what a throw means, and both
 * refresh scripts treat it as drift (`refresh-snapshot` skips the row,
 * `refresh-classification` reports it pending); the 2026-09-19/20
 * catalog-refresh cron died asserting a stale value instead.
 *
 * Date-suffixed/vendor-prefixed examples handled here:
 *   - `claude-haiku-4-5`  → `claude-haiku-4-5-20251001` (date suffix);
 *   - `qwen3-8-max-0902`  → `Qwen/Qwen3.8-Max-0902` (vendor prefix + date);
 *   - `tencent-hy3`       → `tencent/hy3-paid` (vendor prefix + paid);
 *   - `flint-v1-0-free`   → `recursive/flint-v1.0:free` (vendor + free suffix);
 *   - `minimax-m3`        → `MiniMaxAI/MiniMax-M3` (vendor prefix).
 */
export const SLUG_TO_SNAPSHOT_ID = {
  // Identity slugs (the page slug already equals the Snapshot id). Listed
  // explicitly so the map is TOTAL over the pinned set — an unpinned slug is
  // pin drift for `slugMapPinReport` to report, not a silent drop.
  "gpt-6-astra": "gpt-6-astra",
  "gpt-6-luna": "gpt-6-luna",
  "gpt-6-sol": "gpt-6-sol",
  "gpt-6-1-sol": "gpt-6.1-sol",
  "gpt-6-1-terra": "gpt-6.1-terra",
  "gpt-6-2-astra": "gpt-6.2-astra",
  "gpt-6-2-sol": "gpt-6.2-sol",
  "gpt-6-3-astra": "gpt-6.3-astra",
  "claude-fable-5-2": "claude-fable-5-2",
  "claude-fable-5-1": "claude-fable-5-1",
  "claude-fable-5": "claude-fable-5",
  "claude-opus-5-5": "claude-opus-5-5",
  "claude-opus-5": "claude-opus-5",
  "claude-opus-4-8": "claude-opus-4-8",
  "claude-opus-4-7": "claude-opus-4-7",
  "claude-sonnet-5": "claude-sonnet-5",
  "claude-sonnet-5-5": "claude-sonnet-5-5",
  "claude-sonnet-4-6": "claude-sonnet-4-6",
  "deepseek-v4-flash": "deepseek/deepseek-v4-flash",
  "deepseek-v4-flash-fast": "deepseek/deepseek-v4-flash-fast",
  "deepseek-v4-flash-vision-exp": "deepseek/deepseek-v4-flash-vision-exp",
  "deepseek-v4-pro": "deepseek/deepseek-v4-pro",
  "deepseek-v4-1-flash": "deepseek/deepseek-v4.1-flash",
  "claude-haiku-4-5": "claude-haiku-4-5-20251001",
  "claude-haiku-5-5": "claude-haiku-5-5",
  "beam-contributor-free": "reflection/beam-contributor:free",
  "crux-alpha-free": "stealth/crux-alpha:free",
  "deepseek-v4-1-flash-fast": "deepseek/deepseek-v4.1-flash-fast",
  "deepseek-v4-1-flash-ultrafast": "deepseek/deepseek-v4.1-flash-ultrafast",
  "ergo-1-0": "amazon/ergo-1.0",
  "flint-v1-1-free": "recursive/flint-v1.1:free",
  "fugu-ultra": "sakana/fugu-ultra",
  "gemini-3-1-flash-lite": "google/gemini-3.1-flash-lite",
  "gemini-3-5-flash": "google/gemini-3.5-flash",
  "gemini-3-5-flash-lite": "google/gemini-3.5-flash-lite",
  "gemini-3-6-flash": "google/gemini-3.6-flash",
  "gemini-3-7-flash": "google/gemini-3.7-flash",
  "gemini-3-8-flash": "google/gemini-3.8-flash",
  "gemini-4-argon": "google/gemini-4-argon",
  "gemini-4-carbon": "google/gemini-4-carbon",
  "gemini-4-neon": "google/gemini-4-neon",
  "glm-5": "zai-org/GLM-5",
  "glm-5-1": "zai-org/GLM-5.1",
  "glm-5-2": "zai-org/GLM-5.2",
  "glm-5-2-fast": "zai-org/GLM-5.2-Fast",
  "glm-5-3": "zai-org/GLM-5.3",
  "glm-5-3-flash": "z-ai/glm-5.3-flash",
  "glm-5-3-flashx": "z-ai/glm-5.3-flashx",
  "glm-5-4": "zai-org/GLM-5.4",
  "glyph-cluster-free": "stealth/glyph-cluster:free",
  "gpt-5-3-codex": "gpt-5.3-codex",
  "gpt-5-4": "gpt-5.4",
  "gpt-5-4-mini": "gpt-5.4-mini",
  "gpt-5-5": "gpt-5.5",
  "gpt-5-6-luna": "gpt-5.6-luna",
  "gpt-5-6-sol": "gpt-5.6-sol",
  "gpt-5-6-terra": "gpt-5.6-terra",
  "grok-4-5": "xai/grok-4.5",
  "grok-4-6": "xai/grok-4.6",
  "grok-4-7": "xai/grok-4.7",
  hy4: "tencent/hy4",
  "hy4-flash": "tencent/hy4-flash",
  "hy4-preview": "tencent/hy4-preview",
  inkling: "thinkingmachines/inkling",
  "inkling-2-mini": "thinkingmachines/inkling-2-mini",
  "inkling-2-small": "thinkingmachines/inkling-2-small",
  "inkling-small": "thinkingmachines/inkling-small",
  "kimi-k2-5": "moonshotai/Kimi-K2.5",
  "kimi-k2-6": "moonshotai/Kimi-K2.6",
  "kimi-k2-7-code": "moonshotai/Kimi-K2.7-Code",
  "kimi-k2-7-code-highspeed": "moonshotai/Kimi-K2.7-Code-Highspeed",
  "kimi-k3": "moonshotai/Kimi-K3",
  "kimi-k3-1-pro": "moonshotai/Kimi-K3.1-Pro",
  "ling-3-1-flash": "inclusionai/ling-3.1-flash",
  "ling-3-1-flash-1019": "inclusionai/ling-3.1-flash-1019",
  "longcat-2-0": "meituan/LongCat-2.0",
  "mimo-v2-6-flash": "xiaomi/mimo-v2.6-flash",
  "mimo-v2-6-pro": "xiaomi/mimo-v2.6-pro",
  "mimo-v2-6-pro-ultraspeed": "xiaomi/mimo-v2.6-pro-ultraspeed",
  "minimax-m2-5": "MiniMaxAI/MiniMax-M2.5",
  "minimax-m2-7": "MiniMaxAI/MiniMax-M2.7",
  "minimax-m3": "MiniMaxAI/MiniMax-M3",
  "minimax-m3-1-flash": "minimax/minimax-m3.1-flash",
  "minimax-m4": "minimax/minimax-m4",
  "mistral-large-4": "mistral/mistral-large-4",
  "muse-ember": "meta/muse-ember",
  "muse-ember-1-1": "meta/muse-ember-1.1",
  "muse-spark-1-1": "meta/muse-spark-1.1",
  "muse-spark-1-2": "meta/muse-spark-1.2",
  "muse-spark-1-2-contributor": "meta/muse-spark-1.2-contributor",
  "muse-spark-1-3": "meta/muse-spark-1.3",
  "muse-spark-1-3-contributor": "meta/muse-spark-1.3-contributor",
  "muse-spark-open": "meta/muse-spark-open",
  "muse-wonder-1-0": "meta/muse-wonder-1.0",
  "nemotron-3-5-super-vl": "nvidia/nemotron-3.5-super-vl",
  "nemotron-3-ultra-550b-a55b": "nvidia/nemotron-3-ultra-550b-a55b",
  "ornith-1-5-122b": "ornith/ornith-1.5-122b",
  "qwen3-6-max-preview": "Qwen/Qwen3.6-Max-Preview",
  "qwen3-6-plus": "Qwen/Qwen3.6-Plus",
  "qwen3-7-flash": "Qwen/Qwen3.7-Flash",
  "qwen3-7-max": "Qwen/Qwen3.7-Max",
  "qwen3-7-plus": "Qwen/Qwen3.7-Plus",
  "qwen3-8-27b": "Qwen/Qwen3.8-27B",
  "qwen3-8-flash": "Qwen/Qwen3.8-Flash",
  "qwen3-8-max": "Qwen/Qwen3.8-Max",
  "qwen3-8-max-0902": "Qwen/Qwen3.8-Max-0902",
  "qwen3-8-max-prime": "Qwen/Qwen3.8-Max-Prime",
  "qwen3-8-omni-flash": "Qwen/Qwen3.8-Omni-Flash",
  "qwen4-max": "Qwen/Qwen4-Max",
  "step-3-5-flash": "stepfun/Step-3.5-Flash",
  "step-3-7-flash": "stepfun/Step-3.7-Flash",
  "step-5": "stepfun/Step-5",
  "subq-savant-1-4": "subquadratic/subq-savant-1.4",
  "subq-savant-1-4-free": "subquadratic/subq-savant-1.4:free",
  "tencent-hy3": "tencent/hy3-paid",
}

/**
 * Resolves a models-page slug to a Snapshot id, or throws. The map is TOTAL
 * over the pinned set (every slug known at pin time, identity and
 * vendor-prefixed alike, has an entry), so this is an exact join — never a
 * guess, never a silent drop. An unmapped slug is *pin drift* (the page is
 * ahead of the pin), which the caller reports as pending
 * (`refresh-classification` skips it, `refresh-snapshot` skips the row);
 * `slugMapPinReport` is the classifier for all three drift shapes.
 *
 * @param {string} slug
 * @returns {string} the Snapshot id
 */
export function slugToSnapshotId(slug) {
  // Own-key check: a plain-object truthy lookup would let `"constructor"`
  // or `"toString"` resolve to an inherited function, silently bypassing
  // the TOTAL-map contract.
  if (Object.prototype.hasOwnProperty.call(SLUG_TO_SNAPSHOT_ID, slug)) {
    return SLUG_TO_SNAPSHOT_ID[slug]
  }
  throw new Error(
    `could not resolve models-page slug "${String(slug)}": unmapped (docs-ahead pin drift — add a SLUG_TO_SNAPSHOT_ID entry)`,
  )
}

/**
 * Pin-drift report for `SLUG_TO_SNAPSHOT_ID`. The pinned map mirrors two
 * upstream-owned facts — the models-page slug and the Snapshot id — so
 * upstream can move either one out from under it. All three drift classes
 * are **pending reports, never loud failures** (spec #108): the cause is a
 * value change, and a value change must land as a refresh-PR diff, never
 * as a red suite. The 2026-09-19/20 catalog-refresh cron went red exactly
 * because a pinned *value* (`meituan/LongCat-2.0:free`) was asserted
 * against the live shipped ids after upstream renamed the id.
 *
 *  - `stale`: a map value that is no longer a Snapshot id. Needs the
 *    shipped-ids side (`snapshotIds`).
 *  - `dangling`: a map key no live models-page row carries any more while
 *    its pinned id is still shipped — the model lives, the page slug
 *    moved, so the key needs re-pinning. Needs both sides.
 *  - `unmapped`: a live models-page slug the map does not carry yet
 *    (docs-ahead skew). Needs page evidence (`pageSlugs`).
 *
 * A side whose evidence was not supplied reports `null` — "not evaluated",
 * never "clean" — so a caller that skipped the page fetch cannot claim the
 * page-relative classes are empty. `dangling` is restricted to live pins
 * on purpose: a pin whose model also stopped shipping is already `stale`,
 * and a page that renders few rows must not flood the report with every
 * key it happens not to carry.
 *
 * Pure: no I/O, no side effects.
 *
 * @param {{ snapshotIds?: readonly string[], pageSlugs?: readonly string[] }} [evidence]
 * @returns {{ stale: Array<{slug: string, id: string}> | null, dangling: string[] | null, unmapped: string[] | null }}
 */
export function slugMapPinReport({ snapshotIds, pageSlugs } = {}) {
  const haveSnapshot = Array.isArray(snapshotIds)
  const havePage = Array.isArray(pageSlugs)
  const stale = haveSnapshot
    ? Object.entries(SLUG_TO_SNAPSHOT_ID)
        .filter(([, id]) => !snapshotIds.includes(id))
        .map(([slug, id]) => ({ slug, id }))
        .sort((a, b) => a.slug.localeCompare(b.slug))
    : null
  if (!havePage) return { stale, dangling: null, unmapped: null }
  const live = new Set(pageSlugs)
  const dangling =
    haveSnapshot === false
      ? null
      : Object.entries(SLUG_TO_SNAPSHOT_ID)
          .filter(([slug, id]) => !live.has(slug) && snapshotIds.includes(id))
          .map(([slug]) => slug)
          .sort((a, b) => a.localeCompare(b))
  const unmapped = [...live]
    .filter((slug) => !Object.prototype.hasOwnProperty.call(SLUG_TO_SNAPSHOT_ID, slug))
    .sort((a, b) => a.localeCompare(b))
  return { stale, dangling, unmapped }
}

// ---------------------------------------------------------------------------
// Model detail page parser (issue #132 — the cost ladder's third step). The
// detail page (`https://commandcode.ai/models/<slug>`) is live-fetch-only:
// never pinned as a fixture (issue #129 decision), parsed purely when the
// cost ladder needs it. The page renders a 2×2 pricing grid whose rows are
// self-contained `border-b border-border/60` divs:
//
//   <div class="border-b ..."><div class="... uppercase ...">Input<button
//     type="button" aria-label="Input — Price per 1M input (prompt)
//     tokens." ...>i</button></div>
//   <div class="mt-1 text-[21px] font-semibold tabular-nums">$2.50<!-- -->
//     <span ...>/M</span></div></div>
//
// Verified live 2026-09-05 against /models/gpt-5-4 and /models/gpt-6-astra:
// every label's price cell is the `/M` $n cell in the SAME row div, and
// **Cache write is never a row on real detail pages** (those models carry
// only Input/Output/Cache read; the index's per-row `cacheWrite` often
// renders as "—"). So the parser reads Input/Output/Cache read and leaves
// cacheWrite null-unless-present.
//
// Degradation contract (the refresh cost ladder consumes this): a page with
// NO parseable pricing rows yields all-null (a detail page that did not
// render a price table — the ladder moves to the RSC step). A page whose
// pricing grid has SOME rows but a *malformed* cell (a label whose row has
// no `$n /M` cell) is a loud shape failure — the cost ladder must never
// guess a price from a half-parsed page.
// ---------------------------------------------------------------------------

const DETAIL_ROW_RE =
  /<div class="border-b border-border\/60 px-5 py-\[18px\][\s\S]*?<\/div><\/div>/g

const DETAIL_LABEL_RE =
  /uppercase text-muted-foreground">(Input|Output|Cache read|Cache write)<button/
const DETAIL_PRICE_RE = /text-\[21px\] font-semibold tabular-nums">\$([0-9.]+)/

/**
 * Parses the pricing grid of a model detail page into per-1M rates.
 * Pure: no network, no file I/O.
 *
 * - A rate the page does not render (cache write is nearly always absent)
 *   parses to null.
 * - A page with NO pricing rows yields all-null — the caller treats that
 *   as "the detail page carries no price table" and walks on.
 * - A page whose grid has at least one row where a label lacks its `$n /M`
 *   cell is a loud shape failure (throws, naming the label) — never a
 *   silently guessed price.
 *
 * @param {string} html the detail page HTML
 * @returns {{ input: number|null, output: number|null, cacheRead: number|null, cacheWrite: number|null }}
 */
export function parseModelDetailRates(html) {
  const out = { input: null, output: null, cacheRead: null, cacheWrite: null }
  // Isolate each pricing row div, then read its own label + price cell.
  // A row div that does not carry one of the four labels is unrelated
  // content (benchmark tiles etc) and is skipped.
  let sawPricingRow = false
  for (const rowMatch of html.matchAll(DETAIL_ROW_RE)) {
    const row = rowMatch[0]
    const labelMatch = row.match(DETAIL_LABEL_RE)
    if (!labelMatch) continue
    sawPricingRow = true
    const label = labelMatch[1]
    const priceMatch = row.match(DETAIL_PRICE_RE)
    if (!priceMatch) {
      throw new Error(
        `could not parse model detail rates: "${label}" row present without a price cell`,
      )
    }
    const value = Number(priceMatch[1])
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`could not parse model detail rates: non-numeric "${label}" price`)
    }
    out[
      label === "Input"
        ? "input"
        : label === "Output"
          ? "output"
          : label === "Cache read"
            ? "cacheRead"
            : "cacheWrite"
    ] = value
  }
  // A page that has pricing rows but no Input row is a shape change too
  // (the Input row is the one stable row across every real model).
  if (sawPricingRow && out.input === null) {
    throw new Error("could not parse model detail rates: no Input row found")
  }
  return out
}
