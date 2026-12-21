// src/rates-usage/gui/idle.ts — the Rune desktop half's completed-turn signal
// (issue #245; ADR-0026): subscribed through the server service's event
// stream, the counterpart of the v2 TUI's `subscribeV2Idle`. Kept separate
// from init.ts so the unit tests drive filtering and teardown directly with
// fake signals, without the built bundle.
//
// `Server.OnEvent(prefix, { allServers: true })` delivers the server's events
// for every connected server; the payload data of `session.idle` and
// `session.execution.succeeded` carries `sessionID`. Every other session's
// events are ignored; the returned teardown disconnects both connections
// (and the host also disconnects them when the plugin half goes away).
interface TurnSignal {
  Connect(callback: (event: { readonly data?: unknown; readonly serverId?: string }) => void): {
    Disconnect(): void
  }
}

/** The `Server` service slice the turn subscription drives. */
export interface TurnEventsSource {
  OnEvent(prefix: string, options?: { readonly allServers?: boolean }): TurnSignal
}

/** Extracts the session id from an event payload (`{ sessionID }`), if present. */
function sessionIdOf(event: { readonly data?: unknown }): string | undefined {
  const data = event.data
  if (typeof data !== "object" || data === null) return undefined
  const id = (data as Record<string, unknown>)["sessionID"]
  return typeof id === "string" && id !== "" ? id : undefined
}

/**
 * Subscribes both turn events, calling `notify(sessionId, serverId)` for each
 * completed turn in a session. Returns the teardown that disconnects both
 * connections.
 */
export function subscribeSessionTurns(
  server: TurnEventsSource,
  notify: (sessionId: string, serverId: string | undefined) => void,
): () => void {
  const forward = (event: { readonly data?: unknown; readonly serverId?: string }): void => {
    const sessionId = sessionIdOf(event)
    if (sessionId !== undefined) notify(sessionId, event.serverId)
  }
  const offIdle = server.OnEvent("session.idle", { allServers: true }).Connect(forward)
  const offSucceeded = server
    .OnEvent("session.execution.succeeded", { allServers: true })
    .Connect(forward)
  return () => {
    offIdle.Disconnect()
    offSucceeded.Disconnect()
  }
}
