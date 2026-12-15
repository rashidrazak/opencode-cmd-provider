// tests/parse-models-page.test.ts — models page index parser (issue #131).
// The models page is an enrichment source (it decides nothing about what ships): per-row rates,
// coarse Context string, Caps bits, slug list + banded-pricing notes.
import {
  parseCapsLabel,
  parseModelDetailRates,
  parseModelsPage,
  parseRateCell,
  SLUG_TO_SNAPSHOT_ID,
  slugMapPinReport,
  slugToSnapshotId,
} from "../scripts/parse-models-page.mjs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { assert, assertEqual, run, throws } from "./harness.js"

// The committed live capture (tests/fixtures/models-page.html, captured by
// `npm run refresh:fixtures`) must keep parsing — a sanity check that the
// parser still matches the real page shape, not just synthetic fixtures.
const LIVE_FIXTURE = join(import.meta.dirname, "fixtures", "models-page.html")

// Synthetic models-page fixture — minimal but faithful to the live cell
// grammar (name link, context, price cells incl. band footnote markers,
// struck deal prices, "Free", "—", caps aria-label). Seven cells: upstream
// dropped the Tok/s column (2026-09-28), then the Intelligence column (live
// shape verified 2026-11-18).
const PAGE = `<html><body><table>
<thead><tr>
<th>Model</th><th>Context</th><th>Input</th><th>Output</th><th>Cache read</th><th>Cache write</th><th>Caps</th>
</tr></thead>
<tbody>
<tr>
<td><a href="/models/gpt-6-astra">GPT-6 Astra</a></td>
<td><span>1.1M</span></td>
<td><span>$10.00<button type="button" aria-label="GPT-6 Astra: 2 context price bands">+<!-- -->1</button></span></td>
<td><span>$50.00<button type="button" aria-label="GPT-6 Astra: 2 context price bands">+<!-- -->1</button></span></td>
<td><span>$1.00<button type="button" aria-label="GPT-6 Astra: 2 context price bands">+<!-- -->1</button></span></td>
<td><span>$12.50<button type="button" aria-label="GPT-6 Astra: 2 context price bands">+<!-- -->1</button></span></td>
<td><button type="button" aria-label="Capabilities: Text input, Vision, Reasoning"></button></td>
</tr>
<tr>
<td><a href="/models/claude-haiku-4-5">Claude Haiku 4.5</a></td>
<td><span>200K</span></td>
<td><span>$1.00</span></td><td><span>$5.00</span></td><td><span>$0.10</span></td><td><span>$1.25</span></td>
<td><button type="button" aria-label="Capabilities: Text input, Vision"></button></td>
</tr>
<tr>
<td><a href="/models/muse-spark-1-2-contributor">Muse Spark 1.2 Contributor</a><a href="https://commandcode.ai/docs/resources/pricing-limits#muse-spark-1.2-contributor" aria-label="Free — view deal details">FREE</a></td>
<td><span>1M</span></td>
<td><span><s>$0.20</s>$0.10</span></td><td><span><s>$0.40</s>$0.20</span></td><td><span>$0.002</span></td><td><span>—</span></td>
<td><button type="button" aria-label="Capabilities: Text input, Vision, Reasoning"></button></td>
</tr>
<tr>
<td><a href="/models/laguna-s-2-1-free">Laguna S 2.1</a><a href="#" aria-label="Free — view deal details">FREE</a></td>
<td><span>256K</span></td>
<td><span>Free</span></td><td><span>Free</span></td><td><span>Free</span></td><td><span>—</span></td>
<td><button type="button" aria-label="Capabilities: Text input"></button></td>
</tr>
</tbody>
</table></body></html>`

run([
  [
    "parseModelsPage extracts rates, Context string, Caps bits, slugs and clean names",
    () => {
      const { rows, notes } = parseModelsPage(PAGE)
      assertEqual(rows.length, 4)
      const astra = rows[0]
      assertEqual(astra.name, "GPT-6 Astra")
      assertEqual(astra.slug, "gpt-6-astra")
      assertEqual(astra.context, "1.1M")
      assertEqual(astra.caps, { text: true, vision: true, reasoning: true })
      assertEqual(astra.rates, { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 })
      assertEqual(astra.banded, true)
      assertEqual(astra.crossed, { input: null, output: null })
    },
  ],

  [
    "parseModelsPage accepts the 8-cell layout with the restored Intelligence column",
    () => {
      const html = `<table><tr>
<td><a href="/models/gpt-6-3-astra">GPT-6.3 Astra</a></td>
<td><span>1.1M</span></td>
<td><span>64.0</span></td>
<td><span>$8.00<button type="button" aria-label="GPT-6.3 Astra: 2 context price bands">+<!-- -->1</button></span></td>
<td><span>$40.00</span></td><td><span>$0.40</span></td><td><span>$10.00</span></td>
<td><button type="button" aria-label="Capabilities: Text input, Vision, Reasoning"></button></td>
</tr></table>`
      const { rows, notes } = parseModelsPage(html)
      assertEqual(rows.length, 1)
      assertEqual(rows[0].name, "GPT-6.3 Astra")
      assertEqual(rows[0].context, "1.1M")
      assertEqual(rows[0].rates, { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 })
      assertEqual(rows[0].caps, { text: true, vision: true, reasoning: true })
      assertEqual(rows[0].banded, true)
      assert(
        notes.some((n) => n.includes("GPT-6.3 Astra") && n.includes("2 context price bands")),
        `expected a banded-pricing note, got: ${notes.join(" | ")}`,
      )
    },
  ],

  [
    "parseModelsPage extracts the coarse Context string and deals' struck crossed prices",
    () => {
      const { rows } = parseModelsPage(PAGE)
      assertEqual(rows[1].context, "200K")
      assertEqual(rows[1].caps, { text: true, vision: true, reasoning: false })
      assertEqual(rows[1].banded, false)
      const muse = rows[2]
      assertEqual(muse.name, "Muse Spark 1.2 Contributor")
      assertEqual(muse.crossed, { input: "$0.20", output: "$0.40" })
      assertEqual(muse.rates, { input: 0.1, output: 0.2, cacheRead: 0.002, cacheWrite: null })
    },
  ],

  [
    "parseModelsPage treats Free and em-dash cells correctly (free ≠ missing)",
    () => {
      const { rows } = parseModelsPage(PAGE)
      const laguna = rows[3]
      assertEqual(laguna.name, "Laguna S 2.1")
      assertEqual(laguna.rates, { input: 0, output: 0, cacheRead: 0, cacheWrite: null })
      assertEqual(laguna.caps, { text: true, vision: false, reasoning: false })
    },
  ],

  [
    "banded-pricing footnote markers strip and produce a verification note",
    () => {
      const { notes } = parseModelsPage(PAGE)
      const banded = notes.filter((n) => n.includes("GPT-6 Astra"))
      assertEqual(banded.length, 1)
      assert(
        banded[0].includes("2 context price bands") && banded[0].includes("verify against RSC"),
        `expected a banded-pricing note naming the bands, got: ${banded[0]}`,
      )
      assert(notes.length === 1, "only the banded row emits a note")
    },
  ],

  [
    "parseCapsLabel pins the four known combinations",
    () => {
      assertEqual(parseCapsLabel("Capabilities: Text input"), {
        text: true,
        vision: false,
        reasoning: false,
      })
      assertEqual(parseCapsLabel("Capabilities: Text input, Vision"), {
        text: true,
        vision: true,
        reasoning: false,
      })
      assertEqual(parseCapsLabel("Capabilities: Text input, Reasoning"), {
        text: true,
        vision: false,
        reasoning: true,
      })
      assertEqual(parseCapsLabel("Capabilities: Text input, Vision, Reasoning"), {
        text: true,
        vision: true,
        reasoning: true,
      })
    },
  ],

  [
    "a fifth Caps label fails loudly (shape-pinned)",
    () => {
      throws(
        () => parseCapsLabel("Capabilities: Text input, Vision, Reasoning, Audio input"),
        /unknown capability "Audio input"/,
      )
      throws(() => parseCapsLabel("Capabilities: Text input, Video"), /unknown capability "Video"/)
    },
  ],

  [
    "parseRateCell handles dollars, Free, em-dash, band +N markers, and struck crossed prices",
    () => {
      assertEqual(parseRateCell("$1.50"), { price: 1.5, crossed: null })
      assertEqual(parseRateCell("Free"), { price: 0, crossed: null })
      assertEqual(parseRateCell("—"), { price: null, crossed: null })
      assertEqual(parseRateCell("<span>$10.00<button>+1</button></span>"), {
        price: 10,
        crossed: null,
      })
      assertEqual(parseRateCell("<span><s>$0.60</s>$0.30</span>"), { price: 0.3, crossed: "$0.60" })
      // A struck list price in front of `Free` — the Jev Free deal live
      // shape (2026-09-22). Current price zero, struck value crossed.
      assertEqual(
        parseRateCell(
          '<span class="block leading-5 whitespace-nowrap text-foreground"><s class="mr-1 text-[10px] text-muted-foreground/50">$0.042</s>Free</span>',
        ),
        { price: 0, crossed: "$0.042" },
      )
      throws(() => parseRateCell("nope"), /could not parse rate cell/)
    },
  ],

  [
    "slugToSnapshotId resolves vendor-prefixed and date-suffixed ids; unmapped slugs fail loudly",
    () => {
      assertEqual(slugToSnapshotId("claude-haiku-4-5"), "claude-haiku-4-5-20251001")
      assertEqual(slugToSnapshotId("qwen3-8-max-0902"), "Qwen/Qwen3.8-Max-0902")
      assertEqual(slugToSnapshotId("tencent-hy3"), "tencent/hy3-paid")
      assertEqual(slugToSnapshotId("muse-spark-1-3"), "meta/muse-spark-1.3")
      assertEqual(slugToSnapshotId("gpt-6-astra"), "gpt-6-astra")
      throws(() => slugToSnapshotId("brand-new-model"), /unmapped/)
    },
  ],

  [
    "the pinned slug map round-trips every entry, and a pin upstream moved away from is a pending report, never a red test",
    async () => {
      // Structural, not a count pin: every map value must be a real
      // Snapshot id and every Snapshot id must have a slug entry (a new
      // upstream model shows up as a fresh pair, never as a red count).
      //
      // The round-trip half is a self-consistency pin — the map against its
      // own resolver, which upstream cannot move — so it stays loud. The
      // *shipped-ids* half is upstream-owned: when upstream renames a model
      // id the pinned value goes stale, and spec #108 says a value move
      // lands as a refresh-PR diff, never as a red suite. So a stale value
      // is reported as a pending pin (the refresh log and PR body carry the
      // same signal) instead of asserted. The 2026-09-19/20
      // catalog-refresh cron went red asserting exactly this, after
      // upstream renamed `meituan/LongCat-2.0:free` → `meituan/LongCat-2.0`
      // and the refresh had already rewritten the Snapshot.
      const { MODEL_SNAPSHOT } = await import("../src/catalog/snapshot.js")
      const snapshotIds = MODEL_SNAPSHOT.map((model) => model.id)
      const { stale } = slugMapPinReport({ snapshotIds })
      assert(stale !== null, "the shipped-ids side must be evaluated")
      for (const [slug, id] of Object.entries(SLUG_TO_SNAPSHOT_ID)) {
        assertEqual(slugToSnapshotId(slug), id, `${slug} must round-trip`)
      }
      for (const { slug, id } of stale) {
        assertEqual(
          SLUG_TO_SNAPSHOT_ID[slug],
          id,
          `the pending report must name ${slug}'s pinned value`,
        )
      }
      if (stale.length > 0) {
        console.log(
          `parse-models-page: pinned slug map pending — ${stale
            .map(({ slug, id }) => `${slug} → ${id} is not a Snapshot id`)
            .join("; ")}`,
        )
      }
    },
  ],

  [
    "slugMapPinReport classifies stale values, dangling keys, and docs-ahead slugs — and never calls an unevaluated side clean",
    () => {
      // Derivation-style: expectations come from the pinned map itself, so
      // nothing here re-types an upstream value (the pin gate's contract).
      const entries = Object.entries(SLUG_TO_SNAPSHOT_ID)
      const [slug, id] = entries[0]
      // Membership side only: the page-relative classes are null ("not
      // evaluated"), never empty — a caller that skipped the page fetch
      // cannot claim the page is clean.
      const valueOnly = slugMapPinReport({ snapshotIds: [] })
      assert(valueOnly.stale !== null, "stale must be evaluated")
      assert(
        valueOnly.stale.some((pin) => pin.slug === slug && pin.id === id),
        "every pin is stale when nothing ships",
      )
      assertEqual(valueOnly.stale.length, entries.length)
      assertEqual(valueOnly.dangling, null, "dangling needs page evidence")
      assertEqual(valueOnly.unmapped, null, "unmapped needs page evidence")
      // A pin whose model still ships is not stale.
      const clean = slugMapPinReport({ snapshotIds: entries.map(([, value]) => value) })
      assertEqual(clean.stale, [], "no stale pins when every pinned value ships")
      // Page side: a live slug the map does not know is docs-ahead; a key no
      // live row carries is dangling only while its model still ships. (A
      // partial page therefore reports every key it did not carry — the live
      // page mirrors the map ~1:1, so the real report stays short.)
      const pageSlugs = [slug, "brand-new-model"]
      const shippingValues = entries.map(([, value]) => value)
      const both = slugMapPinReport({ snapshotIds: shippingValues, pageSlugs })
      assertEqual(both.stale, [], `${slug} still ships, so nothing is stale`)
      assertEqual(both.unmapped, ["brand-new-model"], "the docs-ahead slug must be reported")
      assert(!both.dangling.includes(slug), `${slug} is live on the page — it cannot dangle`)
      assertEqual(both.dangling.length, entries.length - 1, "every key off this page dangles")
      // Drop the live row: the key dangles (its model still ships)…
      const noRow = slugMapPinReport({ snapshotIds: [id], pageSlugs: ["brand-new-model"] })
      assertEqual(noRow.dangling, [slug], "a pinned key with no live row must dangle")
      // …but not once its model stopped shipping too — that is the stale
      // class, and reporting it twice would double the PR-body noise.
      const modelGone = slugMapPinReport({ snapshotIds: [], pageSlugs: ["brand-new-model"] })
      assertEqual(modelGone.dangling, [], "a pin whose model is gone is stale, not dangling")
      assertEqual(modelGone.stale.length, entries.length)
      // Sorted + unique, so the log lines and the PR body are deterministic.
      const many = slugMapPinReport({ pageSlugs: ["zeta", "alpha", "zeta"] })
      assertEqual(many.unmapped, ["alpha", "zeta"])
    },
  ],

  [
    "off-peak note buttons and discount badges stay out of the parsed name (DeepSeek/MiniMax live shape)",
    () => {
      // The live page puts an off-peak note button (aria-label) and deal
      // badges inside the name cell, but NOT inside the name link — the
      // clean name must come from the link text only.
      const html = `<table><tr>
<td><a href="/models/deepseek-v4-pro">DeepSeek V4 Pro (latest)</a><button type="button" aria-label="Off-peak shown (17h/day) · peak $1.32 / $3.96 01–04 &amp; 06–10 UTC"></button></td>
<td><span>1M</span></td>
<td><span>$0.66</span></td><td><span>$1.98</span></td><td><span>$0.022</span></td><td><span>—</span></td>
<td><button type="button" aria-label="Capabilities: Text input, Reasoning"></button></td>
</tr></table>`
      const { rows, notes } = parseModelsPage(html)
      assertEqual(rows.length, 1)
      assertEqual(rows[0].name, "DeepSeek V4 Pro (latest)")
      assertEqual(rows[0].caps, { text: true, vision: false, reasoning: true })
      assertEqual(rows[0].rates.input, 0.66)
      assertEqual(rows[0].offPeak, true)
      assert(
        notes.some((n) => n.includes("off-peak") && n.includes("verify against RSC")),
        `expected an off-peak verify-against-RSC note, got: ${notes.join(" | ")}`,
      )
    },
  ],

  [
    "parseModelsPage skips retired/ended history rows (5-cell shape) and notes them",
    () => {
      // Live shape since 2026-12-04: retired models render as
      // Model | Context | served span | status badge | successor link / "—".
      // No rates, no Caps cell — history only, so the row enriches nothing.
      const html = `<table>
<tr><th>Model</th><th>Context</th><th>Input</th><th>Output</th><th>Cache read</th><th>Cache write</th><th>Caps</th></tr>
<tr>
<td><a href="/models/step-5-preview">Step 5 Preview</a></td>
<td><span>1M</span></td>
<td colSpan="2"><span>Sep 20 – Nov 30, 2026</span></td>
<td><span>Retired</span></td>
<td><a href="/models/step-5">Step 5 →</a></td>
</tr>
<tr>
<td><a href="/models/gpt-6-astra">GPT-6 Astra</a></td>
<td><span>1.1M</span></td>
<td><span>$10.00</span></td><td><span>$50.00</span></td><td><span>$1.00</span></td><td><span>$12.50</span></td>
<td><button type="button" aria-label="Capabilities: Text input, Vision, Reasoning"></button></td>
</tr>
</table>`
      const { rows, notes } = parseModelsPage(html)
      assertEqual(rows.length, 1, "the history row must not become an enrichment row")
      assertEqual(rows[0].slug, "gpt-6-astra")
      assert(
        notes.some(
          (n) => n.includes("skipped 1 retired/history row") && n.includes("Step 5 Preview"),
        ),
        `expected a history-row skip note, got: ${notes.join(" | ")}`,
      )
    },
  ],

  [
    "a 5-cell row that is not the history shape still fails loudly (column drop, not history)",
    () => {
      // A genuine active-row column drop (Caps gone, row is
      // Model | Context | Input | Output | Cache read) must never be
      // mistaken for the retired-row shape and silently skipped.
      const html = `<table><tr>
<td><a href="/models/gpt-6-astra">GPT-6 Astra</a></td>
<td><span>1.1M</span></td>
<td><span>$10.00</span></td><td><span>$50.00</span></td><td><span>$1.00</span></td>
</tr></table>`
      throws(() => parseModelsPage(html), /has 5 cells, expected 7 or 8/)
    },
  ],

  [
    "parseModelsPage fails loudly when no table or no model rows exist",
    () => {
      throws(() => parseModelsPage("<html><body></body></html>"), /no table found/)
      throws(() => parseModelsPage("<table><tr><th>Model</th></tr></table>"), /no model rows found/)
    },
  ],

  [
    "the live Caps matrix shape is verified end-to-end: every row is one of the four known combos and a fifth fails through parseModelsPage",
    () => {
      // Build a 68-row fixture cycling the exact four aria-label combos
      // seen live (2026-09-05): {Text}, {Text,Vision}, {Text,Reasoning},
      // {Text,Vision,Reasoning}. Mirrors the live evidence that the matrix
      // uses exactly four labels with zero vision/reasoning conflicts.
      const combos = [
        "Capabilities: Text input",
        "Capabilities: Text input, Vision",
        "Capabilities: Text input, Reasoning",
        "Capabilities: Text input, Vision, Reasoning",
      ]
      const slugList = [
        "gpt-6-astra",
        "claude-haiku-4-5",
        "qwen3-8-max-0902",
        "tencent-hy3",
        "muse-spark-1-3",
        "muse-spark-1-2-contributor",
        "deepseek-v4-flash",
        "grok-4-6",
      ]
      const rows = Array.from({ length: 68 }, (_, i) => {
        const slug = slugList[i % slugList.length]
        const combo = combos[i % 4]
        return `<tr>
<td><a href="/models/${slug}">Model ${i}</a></td>
<td><span>${i % 2 ? "1M" : "256K"}</span></td>
<td><span>$1</span></td><td><span>$2</span></td><td><span>$0.1</span></td><td><span>—</span></td>
<td><button type="button" aria-label="${combo}"></button></td>
</tr>`
      })
      const parsed = parseModelsPage(`<table>${rows.join("")}</table>`)
      assertEqual(parsed.rows.length, 68)
      for (const row of parsed.rows) {
        const { text, vision, reasoning } = row.caps
        assert(text === true, `${row.name}: every live row must carry text input`)
        assert(
          typeof vision === "boolean" && typeof reasoning === "boolean",
          `${row.name}: vision/reasoning must be booleans`,
        )
      }
      // The set of distinct (vision, reasoning) pairs covers all four.
      const pairs = new Set(parsed.rows.map((r) => `${r.caps.vision},${r.caps.reasoning}`))
      assertEqual(pairs.size, 4, "all four Caps combos must appear")

      // A fifth label fails loudly through the full page parser.
      const badRow = `<tr>
<td><a href="/models/x">X</a></td><td><span>1M</span></td>
<td><span>$1</span></td><td><span>$2</span></td><td><span>$0.1</span></td><td><span>—</span></td>
<td><button type="button" aria-label="Capabilities: Text input, Vision, Reasoning, Audio input"></button></td>
</tr>`
      throws(() => parseModelsPage(`<table>${badRow}</table>`), /unknown capability "Audio input"/)
    },
  ],

  [
    "the committed live models-page fixture parses fully; known slugs resolve and unknown ones report as pending",
    async () => {
      // Upstream value moves must surface as refresh diffs, never red
      // tests — so this asserts *shape* over the real captured page, not
      // values: active rows parse with the 7- or 8-cell shape (retired rows in
      // the 5-cell history shape are skipped), the Caps bits are within the
      // four combos, and slugs known to the pinned map resolve.
      // A NEW slug (upstream added a model after the map was pinned) is
      // reported as a pending note, not a failure — enrichment must never
      // block shipping (#129); the map gains the entry on the next pin.
      const html = await readFile(LIVE_FIXTURE, "utf-8")
      const { rows } = parseModelsPage(html)
      assert(rows.length > 0, "the models page must parse at least one row")
      const ALLOWED_PAIRS = new Set(["false,false", "true,false", "false,true", "true,true"])
      const pairs = new Set(rows.map((r) => `${r.caps.vision},${r.caps.reasoning}`))
      for (const pair of pairs) {
        assert(ALLOWED_PAIRS.has(pair), `unexpected caps combo (vision,reasoning)=(${pair})`)
      }
      const pending = []
      for (const row of rows) {
        try {
          slugToSnapshotId(row.slug)
        } catch {
          pending.push(row.slug)
        }
      }
      if (pending.length > 0) {
        console.log(
          `parse-models-page: pending slugs not yet in SLUG_TO_SNAPSHOT_ID: ${pending.join(", ")}`,
        )
      }
    },
  ],
])

// --------------------------------------------------------------------------
// Model detail page parser (issue #132 — the cost ladder's third step).
// --------------------------------------------------------------------------

const DETAIL_PAGE = `<div class="grid grid-cols-2 rail-2 rail-lg-noleft">
<div class="border-b border-border/60 px-5 py-[18px] odd:border-r odd:border-border/60"><div class="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.1em] uppercase text-muted-foreground">Input<button type="button" aria-label="Input — Price per 1M input (prompt) tokens." class="relative flex size-[15px] cursor-help items-center justify-center border border-border text-[11px] leading-none text-muted-foreground/70 transition-colors hover:text-foreground focus:outline-none focus-visible:text-foreground focus-visible:ring-1 focus-visible:ring-current after:absolute after:-inset-[14.5px] after:content-[&#x27;&#x27;]" data-state="closed">i</button></div><div class="mt-1 text-[21px] font-semibold tabular-nums">$2.50<!-- --> <span class="text-xs font-normal text-muted-foreground/70">/M</span></div></div>
<div class="border-b border-border/60 px-5 py-[18px] odd:border-r odd:border-border/60"><div class="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.1em] uppercase text-muted-foreground">Output<button type="button" aria-label="Output — Price per 1M output (generated) tokens." class="relative flex size-[15px] cursor-help items-center justify-center border border-border text-[11px] leading-none text-muted-foreground/70 transition-colors hover:text-foreground focus:outline-none focus-visible:text-foreground focus-visible:ring-1 focus-visible:ring-current after:absolute after:-inset-[14.5px] after:content-[&#x27;&#x27;]" data-state="closed">i</button></div><div class="mt-1 text-[21px] font-semibold tabular-nums">$15<!-- --> <span class="text-xs font-normal text-muted-foreground/70">/M</span></div></div>
<div class="border-b border-border/60 px-5 py-[18px] odd:border-r odd:border-border/60"><div class="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.1em] uppercase text-muted-foreground">Cache read<button type="button" aria-label="Cache read — Price per 1M cached input tokens re-read from context — far cheaper than fresh input." class="relative flex size-[15px] cursor-help items-center justify-center border border-border text-[11px] leading-none text-muted-foreground/70 transition-colors hover:text-foreground focus:outline-none focus-visible:text-foreground focus-visible:ring-1 focus-visible:ring-current after:absolute after:-inset-[14.5px] after:content-[&#x27;&#x27;]" data-state="closed">i</button></div><div class="mt-1 text-[21px] font-semibold tabular-nums">$0.25<!-- --> <span class="text-xs font-normal text-muted-foreground/70">/M</span></div></div>
</div>`

run([
  [
    "parseModelDetailRates reads Input/Output/Cache read and leaves absent Cache write null",
    () => {
      const rates = parseModelDetailRates(DETAIL_PAGE)
      assertEqual(rates, { input: 2.5, output: 15, cacheRead: 0.25, cacheWrite: null })
    },
  ],
  [
    "parseModelDetailRates returns null rates when no pricing rows exist",
    () => {
      assertEqual(parseModelDetailRates("<html><body></body></html>"), {
        input: null,
        output: null,
        cacheRead: null,
        cacheWrite: null,
      })
    },
  ],
  [
    "parseModelDetailRates fails loudly when a present Input row lacks a price cell",
    () => {
      // An Input label present but with no `$n /M` cell is a shape change —
      // the cost ladder must never guess a price from a half-parsed page.
      const broken = DETAIL_PAGE.replace(
        '<div class="mt-1 text-[21px] font-semibold tabular-nums">$2.50',
        '<div class="mt-1 text-[21px] font-semibold tabular-nums">',
      )
      throws(() => parseModelDetailRates(broken), /row present without a price cell/)
    },
  ],
])
