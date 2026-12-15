// tests/reasoning.test.ts — reasoning-effort metadata tables (PLAN #5 Part A,
// port of pi's test-models.ts reasoning subset)
import {
  MODEL_EFFORTS,
  REASONING_MODELS,
  deriveReasoningWithoutEfforts,
  isReasoningModel,
  mappedReasoningEffort,
  reasoningVariantsForModel,
  registerCatalogModelEfforts,
  resolveProviderReasoning,
  thinkingMetadataForModel,
} from "../src/provider/reasoning.js"
import { assert, assertEqual, run } from "./harness.js"

run([
  [
    "deriveReasoningWithoutEfforts: an efforts model never appears in the derived set (efforts precedence)",
    () => {
      // Synthetic inputs over the public derivation export — the exact-once
      // invariant holds by construction (issue #111), so the derivation
      // check is locked with synthetic records rather than a
      // post-regeneration cron gate.
      const derived = deriveReasoningWithoutEfforts(
        { "a/model": true, "b/model": true, "c/model": false },
        { "b/model": ["high", "max"] },
      )
      assert(derived.has("a/model"), "capability flag without efforts must be derived")
      assert(
        !derived.has("b/model"),
        "an efforts model must never appear in the reasoning-without-efforts set",
      )
      assert(!derived.has("c/model"), "a false capability flag is never reasoning")
    },
  ],

  [
    "deriveReasoningWithoutEfforts: a capability-flag model without efforts yields reasoning without variants",
    () => {
      // The derived-set member has no efforts entry, so through the public
      // exports it must advertise reasoning with NO variants (`reasoning:
      // true` and no `variants` map is the reasoning-without-efforts
      // behavior opencode sees).
      const capability = { "a/model": true }
      const derived = deriveReasoningWithoutEfforts(capability, {})
      assert(derived.has("a/model"))
      assertEqual(reasoningVariantsForModel("a/model"), undefined)
      assertEqual(
        isReasoningModel("a/model"),
        false,
        "synthetic ids are not in the real generated data",
      )
    },
  ],

  [
    "known reasoning models expose an effort map",
    () => {
      // The id is derived from the generated efforts facts, not pinned:
      // upstream can promote or retire any model at any time (the muse-spark
      // promotion of 2026-09-03), and this check owns the *mapping
      // behavior*, not upstream's values.
      const effortsId = Object.keys(MODEL_EFFORTS)[0]
      assert(effortsId, "the generated efforts facts must not be empty")
      const efforts = MODEL_EFFORTS[effortsId]
      const meta = thinkingMetadataForModel(effortsId)
      assert(meta, "expected metadata")
      assertEqual(meta.thinking.mode, "effort")
      for (const effort of efforts) {
        assertEqual(meta.thinkingLevelMap[effort], effort)
        assertEqual(meta.thinking.effortMap[effort], effort)
      }
      // A level upstream does not advertise maps to null (cycling off).
      assertEqual(meta.thinkingLevelMap.minimal, efforts.includes("minimal") ? "minimal" : null)
    },
  ],

  [
    "unknown models have no metadata",
    () => {
      assertEqual(thinkingMetadataForModel("brand-new/model"), undefined)
      assertEqual(isReasoningModel("brand-new/model"), false)
      // The positive control derives from the generated catalogs rather
      // than pinning a specific upstream id.
      const knownId = Object.keys(MODEL_EFFORTS)[0] ?? [...REASONING_MODELS][0]
      assert(knownId, "the generated catalogs must expose at least one reasoning model")
      assertEqual(isReasoningModel(knownId), true)
    },
  ],

  [
    "mappedReasoningEffort maps through the effort map",
    () => {
      const model = {
        reasoning: true,
        thinkingLevelMap: { high: "high", max: "max" } as Record<string, string | null>,
      }
      assertEqual(mappedReasoningEffort(model, { reasoning: "high" }), "high")
      // Out-of-vocabulary ladder levels snap to the nearest advertised one,
      // ties upward (ADR-0019): minimal → high on a {high, max} model.
      assertEqual(mappedReasoningEffort(model, { reasoning: "minimal" }), "high")
      assertEqual(mappedReasoningEffort(model, { reasoning: "off" }), undefined)
      assertEqual(mappedReasoningEffort(model, undefined), undefined)
    },
  ],

  [
    "mappedReasoningEffort snaps out-of-vocabulary levels to the nearest advertised one (ADR-0019)",
    () => {
      // Synthetic vocabularies — the families' real sets are generated data
      // (Qwen 3.8: low/medium/xhigh; DeepSeek V4 and GLM: subsets of
      // low/high/max); this test owns the snapping behavior, not upstream's
      // current values (pricing-lint gate: tests/no-upstream-value-pins.test.ts).
      const qwen = {
        reasoning: true,
        thinkingLevelMap: { low: "low", medium: "medium", xhigh: "xhigh" } as Record<
          string,
          string | null
        >,
      }
      // Ties snap upward: high is equidistant to medium and xhigh.
      assertEqual(mappedReasoningEffort(qwen, { reasoning: "high" }), "xhigh")
      assertEqual(mappedReasoningEffort(qwen, { reasoning: "max" }), "xhigh")
      assertEqual(mappedReasoningEffort(qwen, { reasoning: "minimal" }), "low")
      const glm = {
        reasoning: true,
        thinkingLevelMap: { low: "low", high: "high", max: "max" } as Record<string, string | null>,
      }
      assertEqual(mappedReasoningEffort(glm, { reasoning: "medium" }), "high")
      assertEqual(mappedReasoningEffort(glm, { reasoning: "xhigh" }), "max")
      assertEqual(mappedReasoningEffort(glm, { reasoning: "minimal" }), "low")
      const deepseek = {
        reasoning: true,
        thinkingLevelMap: { high: "high", max: "max" } as Record<string, string | null>,
      }
      assertEqual(mappedReasoningEffort(deepseek, { reasoning: "low" }), "high")
      assertEqual(mappedReasoningEffort(deepseek, { reasoning: "medium" }), "high")
      // Not a ladder level: dropped, not guessed.
      assertEqual(mappedReasoningEffort(glm, { reasoning: "turbo" }), undefined)
      // Reasoning without advertised levels: nothing to snap to.
      assertEqual(mappedReasoningEffort({ reasoning: true }, { reasoning: "high" }), undefined)
    },
  ],

  [
    "non-reasoning models never map effort",
    () => {
      const model = { reasoning: false, thinkingLevelMap: {} as Record<string, string | null> }
      assertEqual(mappedReasoningEffort(model, { reasoning: "high" }), undefined)
    },
  ],

  [
    "resolveProviderReasoning reads the provider-namespaced AI SDK v3 shape",
    () => {
      assertEqual(
        resolveProviderReasoning({ commandcode: { reasoningEffort: "high" } }, "commandcode"),
        "high",
      )
      assertEqual(
        resolveProviderReasoning({ commandcode: { reasoning: "max" } }, "commandcode"),
        "max",
      )
    },
  ],

  [
    "resolveProviderReasoning falls back to the top-level shape",
    () => {
      assertEqual(resolveProviderReasoning({ reasoningEffort: "high" }, "commandcode"), "high")
      assertEqual(resolveProviderReasoning({ reasoning: "high" }, "commandcode"), "high")
    },
  ],

  [
    "resolveProviderReasoning ignores other provider namespaces",
    () => {
      assertEqual(
        resolveProviderReasoning({ claude: { reasoningEffort: "max" } }, "commandcode"),
        undefined,
      )
      assertEqual(resolveProviderReasoning(undefined, "commandcode"), undefined)
      assertEqual(resolveProviderReasoning(null, "commandcode"), undefined)
    },
  ],

  [
    "MODEL_EFFORTS table is consistent",
    () => {
      for (const [id, efforts] of Object.entries(MODEL_EFFORTS)) {
        assert(id.length > 0, "model id must be non-empty")
        assert(efforts.length > 0, `${id} must list at least one effort`)
        for (const e of efforts) {
          assert(e !== "off", `${id} must not list "off" as an effort`)
        }
      }
    },
  ],

  [
    "reasoningVariantsForModel exposes one variant per supported effort",
    () => {
      // The id and the expected efforts both derive from the generated
      // facts — this test owns the variant-shape behavior, not upstream's
      // current values (pricing-lint gate:
      // tests/no-upstream-value-pins.test.ts).
      const effortsId = Object.keys(MODEL_EFFORTS)[0]
      assert(effortsId, "the generated efforts facts must not be empty")
      const variants = reasoningVariantsForModel(effortsId)
      assert(variants, "expected variants")
      assertEqual(Object.keys(variants), [...MODEL_EFFORTS[effortsId]])
      for (const effort of MODEL_EFFORTS[effortsId]) {
        assertEqual(variants[effort], { reasoningEffort: effort })
      }
    },
  ],

  [
    "reasoningVariantsForModel is empty for non-reasoning models",
    () => {
      assertEqual(reasoningVariantsForModel("brand-new/model"), undefined)
    },
  ],

  [
    "catalog-cache efforts register a newly-added model at runtime (ADR-0024)",
    () => {
      // A model that appears only in the runtime Catalog cache has no entry
      // in the generated tables; the startup hooks feed its cached row here so
      // registration and the request path see its efforts list.
      assertEqual(isReasoningModel("vendor/cache-only-model"), false)
      registerCatalogModelEfforts([
        { id: "vendor/cache-only-model", efforts: ["low", "high", "max"] },
      ])
      try {
        assertEqual(isReasoningModel("vendor/cache-only-model"), true)
        assertEqual(thinkingMetadataForModel("vendor/cache-only-model")?.thinking.efforts, [
          "low",
          "high",
          "max",
        ])
        assertEqual(reasoningVariantsForModel("vendor/cache-only-model"), {
          low: { reasoningEffort: "low" },
          high: { reasoningEffort: "high" },
          max: { reasoningEffort: "max" },
        })
        // The request path resolves a selected effort through the same tables.
        const metadata = thinkingMetadataForModel("vendor/cache-only-model")
        assertEqual(
          mappedReasoningEffort(
            {
              reasoning: isReasoningModel("vendor/cache-only-model"),
              thinkingLevelMap: metadata?.thinkingLevelMap,
            },
            { reasoning: "high" },
          ),
          "high",
        )
      } finally {
        registerCatalogModelEfforts([{ id: "vendor/cache-only-model", efforts: null }])
      }
      assertEqual(isReasoningModel("vendor/cache-only-model"), false)
      assertEqual(reasoningVariantsForModel("vendor/cache-only-model"), undefined)
    },
  ],

  [
    "catalog registration replaces stale rows and normalizes off consistently",
    () => {
      try {
        registerCatalogModelEfforts([{ id: "vendor/stale-model", efforts: ["high"] }])
        assertEqual(isReasoningModel("vendor/stale-model"), true)

        // A later registration is the complete startup view: rows absent from
        // it must not linger from the previous registration.
        registerCatalogModelEfforts([
          { id: "vendor/off-and-low", efforts: ["off", "low"] },
          { id: "vendor/off-only", efforts: ["off"] },
          { id: "vendor/null-efforts", efforts: null },
        ])
        assertEqual(isReasoningModel("vendor/stale-model"), false)
        assertEqual(reasoningVariantsForModel("vendor/stale-model"), undefined)
        assertEqual(reasoningVariantsForModel("vendor/off-and-low"), {
          low: { reasoningEffort: "low" },
        })
        assertEqual(reasoningVariantsForModel("vendor/off-only"), undefined)
        assertEqual(isReasoningModel("vendor/off-only"), false)
        assertEqual(isReasoningModel("vendor/null-efforts"), false)
      } finally {
        registerCatalogModelEfforts([])
      }
    },
  ],
])
