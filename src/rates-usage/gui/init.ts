// src/rates-usage/gui/init.ts — the OpenCode Desktop window half of the Rates &
// usage panel, as a Psychoscript GUI plugin (OpenCode Desktop 2.6+, contract
// 1.22; ADR-0026 supersedes ADR-0025's Electron bundle).
//
// The desktop host loads the plugin folder (plugin.toml + its entry, built as
// dist/gui/init.js from this file) into a window and injects the
// `@opencode/plugin` and `@opencode/ui` modules. One window half contributes:
//
//   - the "Command Code" side panel tab, listed only while the routed session's
//     selected model is a Command Code one (PanelSpec.enabled reads the
//     session record through Sessions.Get). The panel's own built-in launcher
//     (`launcher: true`) is the single + menu / New tab entry — adding a
//     separate `session.panel` `MenuItem` for the same panel would list it
//     twice;
//   - the palette command, gated the same way (CommandSpec.enabled), opening
//     the panel through Layout.OpenPanel;
//   - the panel body: the same five segments as the TUI sidebar composed by
//     the shared `panel-rows.ts` model, plus the live Usage segment over the
//     plugin-RPC bridge (ADR-0020).
//
// Data flow on this host:
//   - the model's `settings.cmd` payload and cost tiers come from the server's
//     model catalog (`GET /api/model` through `Server.Resource`, cached until
//     the catalog changes); the session record carries the selected
//     `providerId`/`modelId`;
//   - live usage runs the shared `createUsagePanel` controller per session,
//     its loader calling `Server.RpcAsync("commandcode", "usage", …)` on the
//     session's own server (needs the `server-rpc` capability in plugin.toml);
//   - completed turns arrive from the server event stream
//     (`session.idle`/`session.execution.succeeded`, see idle.ts);
//   - redraws are requested through `ctx.CreateSignal()` and keyed into the
//     render's `view.Memo` version.
import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { createUsagePanel, type UsagePanel, type UsagePanelState } from "../usage-panel.js"
import { createUsageCache } from "../usage-cache.js"
import { subscribeSessionTurns } from "./idle.js"
import { isCommandCodeSession, modelFromCatalog } from "./panel-model.js"
import { renderPanelColumn } from "./render.js"
import { createDesktopUsageLoader } from "./rpc.js"
import { guiPanelRows } from "./rows.js"

/** The panel id within the plugin; its host tab key is `commandcode:rates-usage`. */
const PANEL_ID = "rates-usage"
/** The tab, heading and launcher title. */
const PANEL_TITLE = "Command Code"
/** The command id within the plugin; published as `<plugin>.<id>`. */
const COMMAND_ID = "rates-usage"
/** The side region width the panel asks for, in points. */
const PANEL_WIDTH = 360

/** One session's live-usage state in this window. */
interface UsageEntry {
  readonly sessionId: string
  readonly serverId: string
  panel?: UsagePanel
  state: UsagePanelState | undefined
  now: number
}

export default plugin.defineWindow((ctx) => {
  const Sessions = ctx.GetService("Sessions")
  const Models = ctx.GetService("Models")
  const Server = ctx.GetService("Server")
  const Layout = ctx.GetService("Layout")
  const changed = ctx.CreateSignal()
  const usageCache = createUsageCache()
  const entries = new Map<string, UsageEntry>()
  let catalogVersion = 0

  // A catalog change invalidates the cached /api/model read and redraws.
  Models.Changed.Connect(() => {
    catalogVersion += 1
    changed.Fire()
  })

  function cacheKey(session: { readonly serverId: string; readonly id: string }): string {
    return `${session.serverId}\n${session.id}`
  }

  // A session that switches its model away from Command Code has its panel
  // withdrawn; release that session's controller (and its countdown timer)
  // promptly.
  Sessions.Changed.Connect((session) => {
    if (session == null) return
    if (isCommandCodeSession(session)) return
    releaseSession(session.id)
  })

  function releaseKey(key: string): void {
    const entry = entries.get(key)
    if (entry === undefined) return
    entries.delete(key)
    entry.panel?.unmount()
  }

  function releaseSession(sessionId: string): void {
    const keys: string[] = []
    entries.forEach((entry, key) => {
      if (entry.sessionId === sessionId) keys.push(key)
    })
    keys.forEach(releaseKey)
  }

  /**
   * The session's usage controller: created on first render, kept while that
   * session's panel is open, released by `onClose` / a model switch away from
   * Command Code. The window-level cache survives the release, so reopening the
   * panel seeds from the last-good snapshot.
   */
  function entryFor(session: Session): UsageEntry {
    const key = cacheKey(session)
    const existing = entries.get(key)
    if (existing !== undefined) return existing
    const entry: UsageEntry = {
      sessionId: session.id,
      serverId: session.serverId,
      state: undefined,
      now: Date.now(),
    }
    // ADR-0020 rule 3: the loader is built per entry, reading the session's own
    // server explicitly, so a session on another server answers with that
    // server's connected account.
    const loader = createDesktopUsageLoader(Server, { server: session.serverId })
    let initializing = true
    const panel = createUsagePanel(loader, {
      // In-memory per window; keyed by `<server>\n<session>` so two servers'
      // sessions cannot seed each other's numbers.
      cache: { key, store: usageCache },
      onChange: (state) => {
        entry.state = state
        // A cache seed calls onChange synchronously while the panel is built
        // inside the render; this frame already reads that state, so only
        // later changes (network lanes, partials) need a redraw signal.
        if (!initializing) changed.Fire()
      },
      onTick: (now) => {
        entry.now = now
        changed.Fire()
      },
    })
    initializing = false
    entry.panel = panel
    entries.set(key, entry)
    // Start off the render call: RPC methods must not be called from a render.
    task.defer(() => {
      void panel.mount()
    })
    return entry
  }

  function turnCompleted(sessionId: string, serverId: string | undefined): void {
    entries.forEach((entry) => {
      if (entry.sessionId !== sessionId) return
      if (serverId !== undefined && entry.serverId !== serverId) return
      entry.panel?.turnCompleted()
    })
  }

  const unsubscribeTurns = subscribeSessionTurns(Server, turnCompleted)
  ctx.Disposing.Connect(() => {
    unsubscribeTurns()
    entries.forEach((entry) => entry.panel?.unmount())
    entries.clear()
  })

  function renderPanel(view: View, props: PanelProps): UiNode | null {
    // No `server` argument: the window's active server is the routed session's
    // server (the one this panel renders for); every server-touching call below
    // still names `session.serverId` explicitly.
    const session = Sessions.Get(props.sessionId)
    if (session == null || !isCommandCodeSession(session)) return null
    // `items: true`: the host splits the model list into per-model JSON strings
    // off the UI thread; only the selected model's record is parsed.
    const catalog = Server.Resource("/api/model", catalogVersion, true, {
      server: session.serverId,
    })
    const entry = entryFor(session)
    const changedVersion = changed.Version()
    return view.Memo(
      "rates-usage-panel",
      `${props.sessionId}:${session.version}:${catalog.generation}:${changedVersion}`,
      () => {
        const model = modelFromCatalog(catalog, session)
        const rows = guiPanelRows(model, entry.state, entry.now)
        if (rows.length === 0) return null
        return renderPanelColumn(ui, rows, {
          title: PANEL_TITLE,
          refreshLabel: "Refresh Command Code usage",
          onRefresh: view.Handler(() => {
            const panel = entry.panel
            if (panel === undefined) return
            task.spawn(async () => {
              await panel.refresh()
            })
          }),
        })
      },
    )
  }

  ctx.AddPanel({
    id: PANEL_ID,
    title: PANEL_TITLE,
    description: "Rates, allowances and live usage for the selected Command Code model",
    icon: "status",
    width: PANEL_WIDTH,
    // The panel's own launcher is the one + menu / New tab entry; it is gated
    // by `enabled` below. (A `session.panel` MenuItem would duplicate it.)
    launcher: true,
    // Narrow windows fold the side region into a switcher; offer the panel
    // there too (the built-in panels use a More-drawer row at order 40).
    mobile: { title: PANEL_TITLE, order: 40, kind: "menu", icon: "status" },
    enabled: (sessionId) => isCommandCodeSession(Sessions.Get(sessionId)),
    render: renderPanel,
    onClose: (props) => releaseSession(props.sessionId),
  })

  ctx.AddCommand({
    id: COMMAND_ID,
    title: "Show Command Code rates and usage",
    keywords: "rates usage allowance tier deal command code",
    group: "Command Code",
    section: "session",
    enabled: () => isCommandCodeSession(Sessions.Routed()),
    run: () => {
      Layout.OpenPanel(PANEL_ID)
    },
  })
})
