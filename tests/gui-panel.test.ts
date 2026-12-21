// tests/gui-panel.test.ts — the OpenCode Desktop GUI half (Psychoscript plugin,
// contract 1.22, ADR-0026), tested at three levels:
//
//   1. packaging: the built plugin folder (dist/gui/plugin.toml + init.js) exists
//      and its manifest names the contract fields the host validates;
//   2. pure units: the SDK-free helpers (rows, panel-model, rpc, idle, render)
//      are imported and driven directly;
//   3. host contract: the BUILT dist/gui/init.js is evaluated as a CommonJS
//      entry with stubbed `@opencode/plugin` / `@opencode/ui` modules and a fake
//      window context, pinning the require set, the panel + command
//      contributions (and the ABSENCE of a separate MenuItem beside the
//      panel's own launcher), the Command Code gate, the model-catalog read,
//      the usage RPC chain, the controller lifecycle and the refresh/turn
//      wiring.
//
// It needs `npm run build:gui` to have produced dist/gui/ (CI's `npm run build`
// runs before `npm test`; locally run `npm run build:gui` first).
import { existsSync, readFileSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { assert, assertEqual, run } from "./harness.js"

const require = createRequire(import.meta.url)
const ROOT = fileURLToPath(new URL("..", import.meta.url))
const GUI_DIR = join(ROOT, "dist", "gui")
const MANIFEST = join(GUI_DIR, "plugin.toml")
const ENTRY = join(GUI_DIR, "init.js")
const pkg = require("../package.json") as { version: string }

function readManifestValue(toml: string, key: string): string | undefined {
  const match = new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "m").exec(toml)
  return match?.[1]
}

// ---------------------------------------------------------------- fake host

interface FakeNode {
  type: string
  props: Record<string, unknown>
  children: unknown
}

function fakeSignal() {
  const listeners: Array<(...args: unknown[]) => void> = []
  let version = 0
  const fire = (...args: unknown[]) => {
    version += 1
    for (const listener of [...listeners]) listener(...args)
  }
  const signal = {
    Connect: (callback: (...args: unknown[]) => void) => {
      listeners.push(callback)
      return {
        Connected: true,
        Disconnect: () => {
          const index = listeners.indexOf(callback)
          if (index !== -1) listeners.splice(index, 1)
        },
      }
    },
    Once: (callback: (...args: unknown[]) => void) => signal.Connect(callback),
    Wait: () => new Promise(() => {}),
    Fire: fire,
    Version: () => version,
  }
  return { signal, fire, listenerCount: () => listeners.length }
}

function createUiStub() {
  const node = (type: string, props: Record<string, unknown> = {}, children: unknown = []) => ({
    type,
    props,
    children,
  })
  return {
    col: (props: unknown, children?: unknown) => node("col", props as object, children ?? []),
    row: (props: unknown, children?: unknown) => node("row", props as object, children ?? []),
    box: (props: unknown, children?: unknown) => node("box", props as object, children ?? []),
    text: (content: unknown, props?: unknown) => node("text", props as object, content),
    rich: (items: unknown, props?: unknown) => node("rich", props as object, items),
    progressBar: (props: unknown) => node("progressBar", props as object, []),
    iconButton: (props: unknown) => node("iconButton", props as object, []),
  }
}

function findNodes(root: unknown, type: string): FakeNode[] {
  const found: FakeNode[] = []
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit)
      return
    }
    if (typeof value !== "object" || value === null) return
    const candidate = value as FakeNode
    if (typeof candidate.type === "string") {
      if (candidate.type === type) found.push(candidate)
      visit(candidate.children)
    }
  }
  visit(root)
  return found
}

/** Every text-ish string rendered in the tree (text nodes and rich segments). */
function treeTexts(root: unknown): string[] {
  const out: string[] = []
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit)
      return
    }
    if (typeof value !== "object" || value === null) return
    const candidate = value as FakeNode
    if (candidate.type === "text") out.push(String(candidate.children))
    if (candidate.type === "rich" && Array.isArray(candidate.children)) {
      for (const segment of candidate.children) {
        if (typeof segment === "object" && segment !== null && "text" in segment) {
          out.push(String((segment as { text: unknown }).text))
        } else if (typeof segment === "string" || typeof segment === "number") {
          out.push(String(segment))
        }
      }
    }
    visit(candidate.children)
  }
  visit(root)
  return out
}

interface CmdRecord {
  id: string
  modelID: string
  providerID: string
  settings?: Record<string, unknown>
  cost?: unknown[]
}

function cmdRecord(id: string): CmdRecord {
  return {
    id,
    modelID: id,
    providerID: "commandcode",
    settings: {
      cmd: {
        tier: "premium",
        free: false,
        allowance: { goat: 100, pro: 110 },
        peakOffPeak: {
          peak: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
          offPeak: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
        },
        benchmark: { intelligence: 39.5 },
      },
    },
    cost: [{ input: 0.3, output: 1.2, cache: { read: 0.006, write: 0 } }],
  }
}

function createSandbox() {
  const deferred: Array<() => void> = []
  const spawned: Array<() => void> = []
  const task = {
    defer: (fn: () => void) => {
      deferred.push(fn)
      return { cancel: () => {} }
    },
    spawn: (fn: () => void) => {
      spawned.push(fn)
      return { cancel: () => {} }
    },
    delay: (_seconds: number, fn: () => void) => {
      deferred.push(fn)
      return { cancel: () => {} }
    },
    wait: () => Promise.resolve(0),
    cancel: () => {},
  }

  const evaluations: Array<{ kind: string; arg?: unknown }> = []
  const contributions: {
    panel?: Record<string, unknown>
    command?: Record<string, unknown>
    menu?: Record<string, unknown>
  } = {}
  const services = {
    Sessions: undefined as unknown,
    Models: undefined as unknown,
    Server: undefined as unknown,
    Layout: undefined as unknown,
  }
  const disposing = fakeSignal()
  const ctx = {
    id: "commandcode",
    half: "window",
    contract: "1.22",
    options: {},
    CreateSignal: () => fakeSignal().signal,
    GetService: (name: string) => {
      evaluations.push({ kind: "GetService", arg: name })
      return services[name as keyof typeof services]
    },
    AddPanel: (spec: Record<string, unknown>) => {
      contributions.panel = spec
      return { Withdraw: () => {}, Refresh: () => {} }
    },
    AddCommand: (spec: Record<string, unknown>) => {
      contributions.command = spec
      return { Withdraw: () => {}, Refresh: () => {} }
    },
    AddMenuItem: (spec: Record<string, unknown>) => {
      contributions.menu = spec
      return { Withdraw: () => {}, Refresh: () => {} }
    },
    Disposing: disposing.signal,
  }
  return { task, deferred, spawned, contributions, services, disposing, ctx }
}

/** Loads the built entry the way the desktop host does: CJS with host modules injected. */
function evaluateBundle(options: { ui?: unknown; task?: unknown } = {}) {
  const code = readFileSync(ENTRY, "utf-8")
  const required: string[] = []
  const pluginStub = {
    defineWindow: (setup: unknown) => ({ __half: true, setup }),
    defineApp: (setup: unknown) => ({ __half: true, setup }),
  }
  const ui = options.ui ?? createUiStub()
  const task = options.task ?? createSandbox().task
  const sandboxRequire = (id: string) => {
    required.push(id)
    if (id === "@opencode/plugin") return pluginStub
    if (id === "@opencode/ui" || id === "@rune/ui") return ui
    throw new Error(`the bundle required a module the desktop host does not share: ${id}`)
  }
  const mod = { exports: {} as Record<string, unknown> }
  const evaluate = new Function("require", "module", "exports", "task", code)
  evaluate(sandboxRequire, mod, mod.exports, task)
  return {
    half: mod.exports as { __half?: boolean; setup?: (ctx: unknown) => void },
    required,
    code,
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await Promise.resolve()
}

function createSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "s1",
    serverId: "local",
    directory: "/tmp/opencode/test-project",
    title: "Test session",
    providerId: "commandcode",
    modelId: "glm-5",
    busy: false,
    version: 1,
    ...overrides,
  }
}

function createHostHarness() {
  const sandbox = createSandbox()
  const sessions = new Map<string, ReturnType<typeof createSession>>()
  const routed = { value: null as ReturnType<typeof createSession> | null }
  const sessionsChanged = fakeSignal()
  const routedChanged = fakeSignal()
  const modelsChanged = fakeSignal()
  const eventSignals = new Map<string, ReturnType<typeof fakeSignal>>()
  const eventCalls: Array<{ prefix: string; options: unknown }> = []
  const resourceCalls: Array<{
    path: string
    version: unknown
    items: unknown
    options: unknown
  }> = []
  const rpcCalls: Array<{ rpcId: string; method: string; input: unknown; options: unknown }> = []
  const layoutOpens: unknown[][] = []
  let resourceJson: unknown = { data: [] }
  let resourceItems: unknown[] | undefined
  let rpcAnswer: unknown = { ok: true, json: { output: { result: { state: "no-credential" } } } }
  const resourceCache = new Map<string, { generation: number; answer: unknown }>()
  let resourceGeneration = 0

  const Server = {
    Resource: (path: string, version: unknown, items?: unknown, options?: unknown) => {
      resourceCalls.push({ path, version, items, options })
      // Like the real cache: one resource per (path, version, server); its
      // generation is stable until the version changes.
      const cacheId = `${path}|${String(version)}|${String(items)}|${JSON.stringify(options ?? null)}`
      let cached = resourceCache.get(cacheId)
      if (cached === undefined) {
        resourceGeneration += 1
        cached = {
          generation: resourceGeneration,
          answer: {
            status: "ready",
            json: items === true ? { location: {} } : resourceJson,
            ...(items === true ? { items: resourceItems } : {}),
          },
        }
        resourceCache.set(cacheId, cached)
      }
      return cached.answer
    },
    RpcAsync: async (rpcId: string, method: string, input: unknown, options: unknown) => {
      rpcCalls.push({ rpcId, method, input, options })
      return rpcAnswer
    },
    OnEvent: (prefix: string, options: unknown) => {
      eventCalls.push({ prefix, options })
      let entry = eventSignals.get(prefix)
      if (entry === undefined) {
        entry = fakeSignal()
        eventSignals.set(prefix, entry)
      }
      return entry.signal
    },
  }
  const Layout = {
    OpenPanel: (...args: unknown[]) => {
      layoutOpens.push(args)
    },
  }
  const Sessions = {
    Get: (sessionId: string) => sessions.get(sessionId) ?? null,
    Routed: () => routed.value,
    Changed: sessionsChanged.signal,
    RoutedChanged: routedChanged.signal,
  }
  const Models = { List: () => [], Changed: modelsChanged.signal }
  sandbox.services.Sessions = Sessions
  sandbox.services.Models = Models
  sandbox.services.Server = Server
  sandbox.services.Layout = Layout

  const { half } = evaluateBundle({ task: sandbox.task })
  half.setup?.(sandbox.ctx)
  // The host memoizes per key by version: an unchanged version returns the
  // cached node without calling build again, so a missing reactive input in
  // the version key shows up as a stale tree in these tests.
  const memos = new Map<string, { version: unknown; node: unknown }>()
  const view = {
    dark: false,
    reducedMotion: false,
    Memo: (key: string, version: unknown, build: () => unknown) => {
      const cached = memos.get(key)
      if (cached !== undefined && cached.version === version) return cached.node
      const node = build()
      memos.set(key, { version, node })
      return node
    },
    Handler: (callback: unknown) => callback,
  }
  const props = {
    sessionId: "s1",
    directory: "/tmp/opencode/test-project",
    active: true,
    placement: "side" as const,
    width: 360,
    height: 800,
  }
  return {
    sandbox,
    sessions,
    routed,
    Server,
    Layout,
    eventSignals,
    eventCalls,
    resourceCalls,
    rpcCalls,
    layoutOpens,
    view,
    props,
    setResourceAnswer: (value: unknown) => {
      resourceJson = value
      resourceItems = undefined
    },
    setCatalogItems: (items: unknown[]) => {
      resourceItems = items
    },
    setRpcAnswer: (value: unknown) => {
      rpcAnswer = value
    },
    modelsChanged,
    sessionsChanged,
    routedChanged,
    panel: sandbox.contributions.panel as Record<string, unknown>,
    command: sandbox.contributions.command as Record<string, unknown>,
    menu: sandbox.contributions.menu as Record<string, unknown>,
  }
}

run([
  [
    "dist/gui/plugin.toml exists with the host manifest fields (npm run build:gui produces it)",
    () => {
      assert(existsSync(MANIFEST), `missing ${MANIFEST} — run npm run build:gui first`)
      assert(existsSync(ENTRY), `missing ${ENTRY} — run npm run build:gui first`)
      const toml = readFileSync(MANIFEST, "utf-8")
      assertEqual(readManifestValue(toml, "id"), "commandcode")
      assertEqual(readManifestValue(toml, "version"), pkg.version)
      // The panel code uses 1.22-only API (ui.progressBar, OnEvent allServers,
      // ProgressBar label, panel launcher/mobile), so pin the contract.
      assertEqual(readManifestValue(toml, "contract"), "1.22")
      assertEqual(readManifestValue(toml, "entry"), "init.js")
      assertEqual(
        /^capabilities = \["server-rpc"\]$/m.test(toml),
        true,
        "manifest requests exactly the server-rpc capability (Server.RpcAsync)",
      )
      const size = statSync(ENTRY).size
      assert(size > 0 && size < 2 * 1024 * 1024, `init.js must stay under 2 MiB (is ${size})`)
    },
  ],
  [
    "rows: every shared row kind maps to its view record",
    async () => {
      const { guiRowView } = await import("../src/rates-usage/gui/rows.js")
      assertEqual(guiRowView(["", ""]), { kind: "gap", label: "", detail: "" })
      assertEqual(guiRowView(["Rates", "", "heading"]), {
        kind: "heading",
        label: "Rates",
        detail: "",
      })
      assertEqual(guiRowView(["in | out | cache r | w", "", "value"]), {
        kind: "value",
        label: "in | out | cache r | w",
        detail: "",
      })
      assertEqual(guiRowView(["Deals unavailable — https://x", ""]), {
        kind: "strong",
        label: "Deals unavailable — https://x",
        detail: "",
      })
      assertEqual(guiRowView(["Tier", "Premium"]), {
        kind: "row",
        label: "Tier",
        detail: "Premium",
      })
      assertEqual(guiRowView(["█████░░░", "42%", "bar", "warning"]), {
        kind: "bar",
        label: "█████░░░",
        detail: "42%",
        tone: "warning",
      })
    },
  ],
  [
    "rows: the desktop composition mirrors the TUI gate and fallback",
    async () => {
      const { guiPanelRows } = await import("../src/rates-usage/gui/rows.js")
      assertEqual(guiPanelRows(undefined, undefined).length, 0)
      const empty = guiPanelRows({}, undefined)
      assert(empty.length > 0, "an unresolvable Command Code model must render all-N/A rows")
      for (const heading of ["Allowance", "Rates", "Other Information"]) {
        assert(
          empty.some((view) => view.kind === "heading" && view.label === heading),
          `the all-N/A set must carry the ${heading} heading`,
        )
      }
    },
  ],
  [
    "panel-model: gate and catalog lookup map the 2.6 session + /api/model shape",
    async () => {
      const { isCommandCodeSession, modelFromCatalog, catalogCandidates, catalogItemCandidates } =
        await import("../src/rates-usage/gui/panel-model.js")
      assert(isCommandCodeSession({ providerId: "commandcode", modelId: "glm-5" }))
      assert(!isCommandCodeSession({ providerId: "openai", modelId: "gpt-x" }))
      assert(!isCommandCodeSession(null))

      const catalog = { data: [cmdRecord("glm-5"), { id: "other", providerID: "openai" }] }
      const model = modelFromCatalog(
        { json: catalog },
        { providerId: "commandcode", modelId: "glm-5" },
      )
      assert(model !== undefined, "a Command Code model resolves")
      assert(
        typeof (model?.settings?.["cmd"] as Record<string, unknown> | undefined)?.["tier"] ===
          "string",
        "the resolved model carries the settings.cmd enrichment payload",
      )
      assertEqual(model?.cost?.length, 1, "the resolved model carries its cost tiers")
      // A record whose wire `id` differs from its upstream `modelID` resolves
      // by `id`: the session's model id and the resource item's id are that id.
      const differing = { ...cmdRecord("glm-5"), modelID: "upstream/glm-5" }
      const viaDiffering = modelFromCatalog(
        { json: { data: [differing] } },
        { providerId: "commandcode", modelId: "glm-5" },
      )
      assert(
        viaDiffering !== undefined && viaDiffering.cost?.length === 1,
        "a record whose id and modelID differ resolves by id",
      )

      // The `items: true` resource read: the host splits per-model JSON strings,
      // so only the selected model's record is parsed (a same-id record from
      // another provider is filtered by the shared gate).
      const decoy = { ...cmdRecord("glm-5"), providerID: "openai" }
      const items = [
        { id: "other", text: "{}" },
        { id: "glm-5", text: JSON.stringify(decoy) },
        { id: "glm-5", text: JSON.stringify(cmdRecord("glm-5")) },
        { id: "glm-5", text: "not json" },
      ]
      const viaItems = modelFromCatalog({ items }, { providerId: "commandcode", modelId: "glm-5" })
      assert(
        viaItems !== undefined && viaItems.cost?.length === 1,
        "the items read resolves the Command Code record",
      )
      assertEqual(
        catalogItemCandidates(items, "glm-5")?.map((candidate) => candidate.providerID),
        ["openai", "commandcode"],
      )

      // A Command Code selection the catalog does not list falls back to the
      // empty record (all-N/A rows), never undefined; another provider is undefined.
      assertEqual(
        modelFromCatalog({ json: catalog }, { providerId: "commandcode", modelId: "x" }),
        {},
      )
      assertEqual(modelFromCatalog({ items }, { providerId: "commandcode", modelId: "x" }), {})
      assertEqual(
        modelFromCatalog({ json: catalog }, { providerId: "openai", modelId: "gpt-x" }),
        undefined,
      )
      assertEqual(modelFromCatalog(undefined, { providerId: "commandcode", modelId: "glm-5" }), {})
      assertEqual(
        modelFromCatalog(
          { json: { data: "nope" } },
          { providerId: "commandcode", modelId: "glm-5" },
        ),
        {},
      )
      assertEqual(
        modelFromCatalog(
          { json: {}, items: undefined },
          { providerId: "commandcode", modelId: "glm-5" },
        ),
        {},
      )
      const candidates = catalogCandidates({
        data: [null, { providerID: "commandcode" }, { id: "a", providerID: "p" }],
      })
      assertEqual(candidates?.length, 1)
      assertEqual(candidates?.[0]?.id, "a")
    },
  ],
  [
    "rpc: createDesktopUsageLoader calls Server.RpcAsync and parses the wrapped output",
    async () => {
      const { createDesktopUsageLoader } = await import("../src/rates-usage/gui/rpc.js")
      const calls: unknown[] = []
      const server = {
        RpcAsync: async (...args: unknown[]) => {
          calls.push(args)
          return {
            ok: true,
            json: {
              output: {
                result: {
                  state: "usage",
                  snapshot: { plan: "pro", fiveHour: { used: 1.5, cap: 3 } },
                },
              },
            },
          }
        },
      }
      const load = createDesktopUsageLoader(server, { server: "local" })
      const outcome = await load({
        scope: { orgId: "org-1" },
        previous: { plan: "go" },
        signal: new AbortController().signal,
        now: Date.now(),
      })
      assertEqual(outcome.result.state, "usage")
      assertEqual(
        outcome.result.state === "usage" ? outcome.result.snapshot.plan : undefined,
        "pro",
      )
      assertEqual(calls.length, 1)
      const [rpcId, method, input, options] = calls[0] as [string, string, unknown, unknown]
      assertEqual(rpcId, "commandcode")
      assertEqual(method, "usage")
      assertEqual(input, { scope: { orgId: "org-1" }, previous: { plan: "go" } })
      assertEqual(options, { server: "local", timeout: 60 })

      // Transport failure, non-ok answer and a thrown call all degrade to
      // `unavailable` — never to a guessed account.
      const failing = createDesktopUsageLoader({
        RpcAsync: async () => ({ ok: false, json: undefined }),
      })
      const request = { signal: new AbortController().signal, now: Date.now() }
      assertEqual((await failing(request)).result, { state: "unavailable" })
      const throwing = createDesktopUsageLoader({
        RpcAsync: async () => {
          throw new Error("offline")
        },
      })
      assertEqual((await throwing(request)).result, { state: "unavailable" })
      const empty = createDesktopUsageLoader({ RpcAsync: async () => null })
      assertEqual((await empty(request)).result, { state: "unavailable" })
    },
  ],
  [
    "idle: subscribeSessionTurns extracts the session id from both events and disconnects both",
    async () => {
      const { subscribeSessionTurns } = await import("../src/rates-usage/gui/idle.js")
      const signals = new Map<string, ReturnType<typeof fakeSignal>>()
      const server = {
        OnEvent: (prefix: string) => {
          let entry = signals.get(prefix)
          if (entry === undefined) {
            entry = fakeSignal()
            signals.set(prefix, entry)
          }
          return entry.signal
        },
      }
      const seen: Array<{ sessionId: string; serverId: string | undefined }> = []
      const unsubscribe = subscribeSessionTurns(server, (sessionId, serverId) => {
        seen.push({ sessionId, serverId })
      })
      const idle = signals.get("session.idle")
      const succeeded = signals.get("session.execution.succeeded")
      assert(idle !== undefined && succeeded !== undefined, "both turn events are subscribed")
      // Payloads without a sessionID (malformed / other event shapes) drop.
      idle.fire({ data: {}, serverId: "local" })
      idle.fire({ data: { sessionID: "s1" }, serverId: "remote" })
      succeeded.fire({ data: { sessionID: "s2" }, serverId: "local" })
      succeeded.fire({ serverId: "local" })
      assertEqual(seen, [
        { sessionId: "s1", serverId: "remote" },
        { sessionId: "s2", serverId: "local" },
      ])
      unsubscribe()
      assertEqual(idle.listenerCount(), 0)
      assertEqual(succeeded.listenerCount(), 0)
    },
  ],
  [
    "render: rows map onto ui nodes (headings, labels, native usage bars)",
    async () => {
      const { renderPanelColumn } = await import("../src/rates-usage/gui/render.js")
      const ui = createUiStub()
      let refreshed = 0
      const views = [
        { kind: "heading", label: "Usage", detail: "" },
        { kind: "gap", label: "", detail: "" },
        { kind: "value", label: "5-hour", detail: "" },
        { kind: "strong", label: "Deals unavailable", detail: "" },
        { kind: "row", label: "Tier", detail: "Premium" },
        { kind: "bar", label: "████", detail: " 36%", tone: "warning" },
        { kind: "bar", label: "████", detail: "90%", tone: "error" },
      ] as const
      const tree = renderPanelColumn(ui, [...views], {
        title: "Command Code",
        refreshLabel: "Refresh Command Code usage",
        onRefresh: () => {
          refreshed += 1
        },
      })
      const root = tree as unknown as FakeNode
      assertEqual(root.type, "col")
      assertEqual(root.props["scrollY"], true)
      const texts = treeTexts(tree)
      assert(texts.includes("Command Code"), "the header title renders")
      assert(texts.includes("Usage"), "the heading renders")
      assert(texts.includes("Tier") && texts.includes("Premium"), "label/value rows render")
      assert(texts.includes("5-hour"), "value lines render")
      const rich = findNodes(tree, "rich")
      assertEqual(rich.length, 1)
      assertEqual((rich[0]?.props as Record<string, unknown>)["color"], "text-strong")
      assertEqual(rich[0]?.children, [{ text: "Usage", weight: "semibold", underline: true }])
      const bars = findNodes(tree, "progressBar")
      assertEqual(bars.length, 2)
      assertEqual((bars[0]?.props as Record<string, unknown>)["value"], 36)
      assertEqual((bars[0]?.props as Record<string, unknown>)["tone"], "warning")
      assertEqual((bars[1]?.props as Record<string, unknown>)["tone"], "danger")
      const buttons = findNodes(tree, "iconButton")
      assertEqual(buttons.length, 1)
      assertEqual((buttons[0]?.props as Record<string, unknown>)["icon"], "refresh")
      ;(buttons[0]?.props as { onPress: () => void }).onPress()
      assertEqual(refreshed, 1, "the refresh button wires its handler")
    },
  ],
  [
    "bundle: exports a window half whose require set is exactly the host modules",
    () => {
      const { half, required, code } = evaluateBundle()
      assertEqual(half.__half, true, "module.exports is the PluginHalf defineWindow returned")
      assert(typeof half.setup === "function", "the window half carries its setup")
      assertEqual(
        [...new Set(required)].sort(),
        ["@opencode/plugin", "@opencode/ui"],
        "the bundle requires exactly the host modules its code imports",
      )
      assert(!/require\s*\(\s*(?!["'])/.test(code), "the bundle must not compute require targets")
      // Scan without comments: identifier bans are about runtime behavior, and
      // source comments legitimately mention e.g. Intl or fetch.
      const bare = code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1")
      for (const banned of [
        "process.",
        "new Function",
        "eval(",
        "Symbol(",
        "Proxy(",
        "Intl",
        "toLocaleString(",
        "structuredClone",
        "globalThis",
        "Buffer",
        "TextEncoder",
        "fetch(",
      ]) {
        assert(!bare.includes(banned), `the bundle must not use ${banned}`)
      }
    },
  ],
  [
    "bundle: setup contributes the panel and command, with the panel launcher as the one + menu entry",
    () => {
      const host = createHostHarness()
      assertEqual(host.sandbox.contributions.panel !== undefined, true)
      assertEqual(host.sandbox.contributions.command !== undefined, true)
      // The Panel's built-in launcher already lists it in the + menu and the
      // New tab view; a separate `session.panel` MenuItem would show a second
      // "Command Code" row there (the duplicate-tab bug).
      assertEqual(
        host.sandbox.contributions.menu,
        undefined,
        "no MenuItem may be contributed beside the panel's own launcher",
      )
      assertEqual(host.panel["id"], "rates-usage")
      assertEqual(host.panel["title"], "Command Code")
      assertEqual(host.panel["icon"], "status")
      assertEqual(host.panel["width"], 360)
      assertEqual(host.panel["launcher"], true)
      assert(
        typeof host.panel["description"] === "string" && host.panel["description"] !== "",
        "the launcher card carries its description",
      )
      const mobile = host.panel["mobile"] as Record<string, unknown> | undefined
      assert(mobile !== undefined, "narrow windows get a switcher entry too")
      assertEqual(mobile["title"], "Command Code")
      assertEqual(mobile["order"], 40)
      assertEqual(mobile["kind"], "menu")
      assertEqual(mobile["icon"], "status")
      assert(typeof host.panel["enabled"] === "function")
      assert(typeof host.panel["render"] === "function")
      assert(typeof host.panel["onClose"] === "function")
      assertEqual(host.command["id"], "rates-usage")
      assertEqual(host.command["title"], "Show Command Code rates and usage")
      assertEqual(host.command["group"], "Command Code")
      assertEqual(host.command["section"], "session")
      assertEqual(host.command["slash"], undefined, "no slash command in the desktop composer")
      assert(typeof host.command["enabled"] === "function")
    },
  ],
  [
    "bundle: panel and command are gated to Command Code sessions",
    () => {
      const host = createHostHarness()
      host.sessions.set("s1", createSession())
      host.sessions.set("s2", createSession({ id: "s2", providerId: "openai", modelId: "gpt-x" }))
      const panelEnabled = host.panel["enabled"] as (sessionId: string) => boolean
      assertEqual(panelEnabled("s1"), true)
      assertEqual(panelEnabled("s2"), false)
      assertEqual(panelEnabled("missing"), false)

      const commandEnabled = host.command["enabled"] as () => boolean
      const commandRun = host.command["run"] as () => void
      host.routed.value = host.sessions.get("s1") ?? null
      assertEqual(commandEnabled(), true)
      commandRun()
      assertEqual(host.layoutOpens.length, 1)
      assertEqual(host.layoutOpens[0], ["rates-usage"])
      host.routed.value = host.sessions.get("s2") ?? null
      assertEqual(commandEnabled(), false)
      host.routed.value = null
      assertEqual(commandEnabled(), false)
    },
  ],
  [
    "bundle: renders the shared segments from /api/model and the live usage RPC",
    async () => {
      const host = createHostHarness()
      host.sessions.set("s1", createSession())
      host.setCatalogItems([{ id: "glm-5", text: JSON.stringify(cmdRecord("glm-5")) }])
      const now = Date.now()
      host.setRpcAnswer({
        ok: true,
        json: {
          output: {
            result: {
              state: "usage",
              snapshot: {
                plan: "pro",
                fiveHour: { used: 1.5, cap: 3, resetAt: now + 3_600_000 },
              },
            },
          },
        },
      })
      const render = host.panel["render"] as (view: unknown, props: unknown) => unknown
      const tree = render(host.view, host.props)
      assert(tree !== null && tree !== undefined, "a Command Code session renders the panel")
      assertEqual(host.resourceCalls.length, 1)
      assertEqual(host.resourceCalls[0]?.path, "/api/model")
      assertEqual(host.resourceCalls[0]?.items, true)
      assertEqual(host.resourceCalls[0]?.options, { server: "local" })

      const firstTexts = treeTexts(tree)
      assert(firstTexts.includes("Command Code"), "header renders")
      assert(firstTexts.includes("Tier") && firstTexts.includes("Premium"), "model rows render")
      assert(firstTexts.includes("GOAT") && firstTexts.includes("$100/mo"), "allowance renders")
      assert(firstTexts.includes("Peak Windows") || firstTexts.includes("Peak"), "rates render")
      assert(firstTexts.includes("Intelligence") && firstTexts.includes("39.5"), "info renders")
      assertEqual(
        render(host.view, host.props),
        tree,
        "an unchanged frame reuses the memoized tree (no rebuild)",
      )

      // The usage controller starts off the render call via task.defer; once
      // flushed, the RPC chain lands and the Usage segment renders.
      assertEqual(host.rpcCalls.length, 0, "no RPC runs during the render call itself")
      assert(host.sandbox.deferred.length > 0, "the mount chain is deferred off render")
      host.sandbox.deferred.splice(0).forEach((fn) => fn())
      await flushMicrotasks()
      assertEqual(host.rpcCalls.length, 1)
      assertEqual(host.rpcCalls[0], {
        rpcId: "commandcode",
        method: "usage",
        input: {},
        options: { server: "local", timeout: 60 },
      })

      const updated = render(host.view, host.props)
      assert(updated !== tree, "the usage landing bumps the redraw signal and invalidates the memo")
      const texts = treeTexts(updated)
      assert(texts.includes("Usage"), "the Usage heading renders once usage lands")
      assert(texts.includes("5-hour"), "the meter label renders")
      const bars = findNodes(updated, "progressBar")
      assert(bars.length >= 1, "the usage meter renders as a progress bar")
      assertEqual((bars[0]?.props as Record<string, unknown>)["value"], 50)
      assertEqual((bars[0]?.props as Record<string, unknown>)["tone"], "warning")

      // The refresh button forces another chain through task.spawn.
      const buttons = findNodes(updated, "iconButton")
      assert(buttons.length >= 1)
      ;(buttons[0]?.props as { onPress: () => void }).onPress()
      const spawned = host.sandbox.spawned.splice(0)
      assertEqual(spawned.length, 1, "refresh runs through task.spawn")
      spawned.forEach((fn) => fn())
      await flushMicrotasks()
      assertEqual(host.rpcCalls.length, 2, "refresh triggers another usage chain")

      // A non-Command Code session renders nothing.
      host.sessions.set("s2", createSession({ id: "s2", providerId: "openai" }))
      assertEqual(
        render(host.view, { ...host.props, sessionId: "s2" }),
        null,
        "a non-Command Code session renders no panel",
      )

      // Turn events are subscribed on both server event types for all servers.
      const prefixes = host.eventCalls.map((call) => call.prefix).sort()
      assertEqual(prefixes, ["session.execution.succeeded", "session.idle"])
      for (const call of host.eventCalls) {
        assertEqual(call.options, { allServers: true })
      }
      // Firing a turn event for the watched session schedules the throttled
      // refresh path without throwing, and disposal unmounts the controller.
      host.eventSignals.get("session.idle")?.fire({
        data: { sessionID: "s1" },
        serverId: "local",
      })
      host.sandbox.disposing.fire("window-close")
    },
  ],
  [
    "bundle: a model-catalog change refetches and redraws the panel",
    async () => {
      const host = createHostHarness()
      host.sessions.set("s1", createSession())
      host.setCatalogItems([{ id: "glm-5", text: JSON.stringify(cmdRecord("glm-5")) }])
      const render = host.panel["render"] as (view: unknown, props: unknown) => unknown
      const firstTree = render(host.view, host.props)
      assertEqual(host.resourceCalls[0]?.version, 0)
      assert(treeTexts(firstTree).includes("Premium"))
      // First render mounted the usage controller; flush it so its landing
      // signal is consumed before the catalog change is measured.
      host.sandbox.deferred.splice(0).forEach((fn) => fn())
      await flushMicrotasks()
      // A refreshed catalog (same model id, new tier) must rebuild the frame
      // through the new resource generation / redraw signal.
      const updated = cmdRecord("glm-5")
      host.setCatalogItems([
        {
          id: "glm-5",
          text: JSON.stringify({
            ...updated,
            settings: {
              cmd: {
                ...(updated.settings?.["cmd"] as Record<string, unknown>),
                tier: "opensource",
                free: true,
              },
            },
          }),
        },
      ])
      host.modelsChanged.fire()
      const tree = render(host.view, host.props)
      assertEqual(host.resourceCalls.length, 2)
      assertEqual(host.resourceCalls[1]?.version, 1)
      assert(tree !== firstTree, "the catalog change invalidates the memoized frame")
      const texts = treeTexts(tree)
      assert(texts.includes("Open Source") && texts.includes("FREE"), "the refreshed rows render")
      assert(!texts.includes("Premium"), "the stale tier is gone")
      host.sandbox.disposing.fire("window-close")
    },
  ],
  [
    "bundle: switching to another Command Code model in the session invalidates the memo",
    () => {
      const host = createHostHarness()
      host.sessions.set("s1", createSession())
      const other = cmdRecord("glm-6")
      host.setCatalogItems([
        { id: "glm-5", text: JSON.stringify(cmdRecord("glm-5")) },
        {
          id: "glm-6",
          text: JSON.stringify({
            ...other,
            settings: {
              cmd: {
                ...(other.settings?.["cmd"] as Record<string, unknown>),
                tier: "opensource",
                free: true,
              },
            },
          }),
        },
      ])
      const render = host.panel["render"] as (view: unknown, props: unknown) => unknown
      const first = render(host.view, host.props)
      assert(treeTexts(first).includes("Premium"))
      // Mid-session model switch: the session record gets a new version and
      // modelId; the resource and redraw versions are unchanged.
      host.sessions.set("s1", createSession({ version: 2, modelId: "glm-6" }))
      const next = render(host.view, host.props)
      assert(next !== first, "a session version/model change invalidates the memoized frame")
      const texts = treeTexts(next)
      assert(texts.includes("Open Source") && texts.includes("FREE"), "the new model's rows render")
      assert(!texts.includes("Premium"), "the previous model's rows are gone")
      // The deferred mount never ran, so no timer needs clearing; dispose anyway.
      host.sandbox.disposing.fire("window-close")
    },
  ],
  [
    "bundle: closing or switching away from the panel releases its controller; reopening seeds from cache",
    async () => {
      const realSetTimeout = globalThis.setTimeout
      const realClearTimeout = globalThis.clearTimeout
      const activeTimers = new Map<unknown, number>()
      const patchedSetTimeout = ((
        callback: (...args: unknown[]) => void,
        ms?: number,
        ...args: unknown[]
      ) => {
        // A guard timer that never fires during the test; cleared in finally.
        const handle = realSetTimeout(callback, 1_000_000_000, ...args)
        activeTimers.set(handle, ms ?? 0)
        return handle
      }) as typeof setTimeout
      const patchedClearTimeout = ((handle?: unknown) => {
        if (handle !== undefined) activeTimers.delete(handle)
        realClearTimeout(handle as ReturnType<typeof setTimeout>)
      }) as typeof clearTimeout
      globalThis.setTimeout = patchedSetTimeout
      globalThis.clearTimeout = patchedClearTimeout
      try {
        const host = createHostHarness()
        host.sessions.set("s1", createSession())
        host.setCatalogItems([{ id: "glm-5", text: JSON.stringify(cmdRecord("glm-5")) }])
        host.setRpcAnswer({ ok: true, json: { output: { result: { state: "no-credential" } } } })
        const render = host.panel["render"] as (view: unknown, props: unknown) => unknown
        const onClose = host.panel["onClose"] as (props: unknown) => void

        const first = render(host.view, host.props)
        assert(treeTexts(first).includes("Tier"))
        assertEqual(activeTimers.size, 0, "no timers before the deferred mount")
        host.sandbox.deferred.splice(0).forEach((fn) => fn())
        await flushMicrotasks()
        assertEqual(host.rpcCalls.length, 1)
        assert(activeTimers.size >= 1, "the mounted controller keeps its countdown timer")

        // Closing the panel tab unmounts the controller and clears its timer.
        onClose({ ...host.props })
        assertEqual(activeTimers.size, 0, "onClose releases the controller's timer")

        // Reopening seeds from the window cache: the Usage segment is on screen
        // from the first frame, before any new RPC chain settles.
        const reopened = render(host.view, host.props)
        assertEqual(host.rpcCalls.length, 1, "reopening made no synchronous RPC call")
        assert(
          treeTexts(reopened).includes("Usage"),
          "the cached usage state seeds the reopened panel",
        )
        host.sandbox.deferred.splice(0).forEach((fn) => fn())
        await flushMicrotasks()
        assertEqual(host.rpcCalls.length, 2)
        assert(activeTimers.size >= 1)

        // Switching the session's model away from Command Code also releases it.
        host.sessionsChanged.fire(
          createSession({ version: 2, providerId: "openai", modelId: "gpt-x" }),
        )
        assertEqual(activeTimers.size, 0, "a model switch away releases the controller's timer")
      } finally {
        for (const handle of [...activeTimers.keys()]) {
          realClearTimeout(handle as ReturnType<typeof setTimeout>)
        }
        globalThis.setTimeout = realSetTimeout
        globalThis.clearTimeout = realClearTimeout
      }
    },
  ],
])
