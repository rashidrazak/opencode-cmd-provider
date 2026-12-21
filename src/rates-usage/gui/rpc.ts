// src/rates-usage/gui/rpc.ts — the Rune desktop half's usage loader (ADR-0020,
// ADR-0026). Unlike the old Electron half, the Rune GUI SDK has no
// `client.rpc(...).usage()` subclient: a window half calls a server plugin RPC
// through `Server.RpcAsync(rpcId, method, input)` (needs the `server-rpc`
// capability declared in plugin.toml), which is `POST /api/rpc/<rpcId>/<method>`
// and answers `{ output: <handler result> }`.
//
// The loader sends the same wire input the TUI's loader does — cached scope
// and last-good snapshot, parsed defensively on return by
// `parseUsageOutcome` — and degrades to `unavailable` on any transport or
// shape failure. RPC progress events do not cross this API, so the loader
// publishes no partials; the panel fills when the chain settles, seeded from
// its last-good cache meanwhile.
import { isRecord } from "../../provider/converters.js"
import { USAGE_RPC_ID, USAGE_RPC_METHOD, parseUsageOutcome } from "../usage-rpc-protocol.js"
import type { UsageRpcInput } from "../usage-rpc-protocol.js"
import type { UsageLoader } from "../usage-panel.js"

/** The `Server` service slice the loader drives. */
export interface UsageRpcServer {
  RpcAsync(
    rpcId: string,
    method: string,
    input?: unknown,
    options?: { readonly server?: string; readonly timeout?: number },
  ): Promise<{ readonly ok: boolean; readonly json?: unknown } | null | undefined>
}

/** Server request budget: the billing legs run parallel with a 25 s cap. */
const RPC_TIMEOUT_SECONDS = 60

/**
 * The desktop half's chain: one server-RPC call per load, targeting the
 * session's own server (`options.server`) so a session on any server that
 * runs the plugin answers with that server's connected account.
 */
export function createDesktopUsageLoader(
  server: UsageRpcServer,
  options: { readonly server?: string } = {},
): UsageLoader {
  return async (request) => {
    const input: UsageRpcInput = {
      ...(request.scope === undefined ? {} : { scope: request.scope }),
      ...(request.previous === undefined ? {} : { previous: request.previous }),
    }
    let response: { readonly ok: boolean; readonly json?: unknown } | null | undefined
    try {
      response = await server.RpcAsync(USAGE_RPC_ID, USAGE_RPC_METHOD, input, {
        ...(options.server === undefined ? {} : { server: options.server }),
        timeout: RPC_TIMEOUT_SECONDS,
      })
    } catch {
      return { result: { state: "unavailable" } }
    }
    if (response == null || !response.ok) return { result: { state: "unavailable" } }
    // The RPC HTTP response wraps the handler's return in `{ output: ... }`;
    // `parseUsageOutcome` validates the handler payload defensively.
    const json = response.json
    const outcome = isRecord(json) && "output" in json ? json["output"] : json
    return parseUsageOutcome(outcome)
  }
}
