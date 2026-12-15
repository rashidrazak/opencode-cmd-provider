// tests/helpers/mock-cc.ts — in-process mock Command Code server (PLAN #3 Part A)
//
// Used by the stream tests here and by integration tests in #8/#9 and the
// E2E harness in #12. Emulates POST /v1/generate (SSE) and
// GET /provider/v1/models, and records request hits.
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"

/**
 * Mock SSE script for the streaming endpoints. A record is written as one
 * `data:` line; `"end"` closes the response; `"stall"` holds the connection
 * open with nothing further, so the client has to abort or time out — used to
 * exercise the mid-stream abort and error paths (issue #72).
 */
export type MockEvents = Array<Record<string, unknown> | "end" | "stall">

export interface MockCcOptions {
  models?: unknown
  /** status served by GET /provider/v1/models when set (e.g. 500 to exercise the note-only divergence path) */
  modelsStatus?: number
  /** body served by GET /provider/v1/models as-is (e.g. non-JSON to exercise the note-only divergence path) */
  modelsRaw?: string
  /** JSON body served at GET /provider/v1/models?view=client (decides which models ship, ADR-0024) */
  catalog?: unknown
  /** body served at GET /provider/v1/models?view=client as-is (shape-failure tests) */
  catalogRaw?: string
  /** status for GET /provider/v1/models?view=client (unreachable-catalog tests) */
  catalogStatus?: number
  /** events to emit for POST /v1/generate; last event wins for infinite repetition */
  stream?: MockEvents
  status?: number
  errorBody?: string
  /** Retry-After seconds sent with a non-OK /v1/generate response (mirrored on provider endpoints) */
  retryAfter?: number
  /** how many consecutive error responses /v1/generate serves before falling through to stream (default: always error) */
  generateErrorCount?: number
  /** called with the parsed /v1/generate request body, headers, and the raw
   * body as it arrived (byte-level assertions, e.g. a continuation re-POSTing
   * the same bytes) */
  onGenerate?: (
    body: Record<string, unknown>,
    headers: Record<string, string>,
    rawBody: string,
  ) => void
  /** OpenAI chat completions SSE events for POST /provider/v1/chat/completions */
  chatCompletionsStream?: MockEvents
  chatCompletionsStatus?: number
  chatCompletionsErrorBody?: string
  /** Retry-After seconds sent with a non-OK /provider/v1/chat/completions response */
  chatCompletionsRetryAfter?: number
  /** how many consecutive error responses chat/completions serves before falling through to stream */
  chatCompletionsErrorCount?: number
  onChatCompletions?: (body: Record<string, unknown>, headers: Record<string, string>) => void
  /** Anthropic messages SSE events for POST /provider/v1/messages */
  messagesStream?: MockEvents
  messagesStatus?: number
  messagesErrorBody?: string
  /** Retry-After seconds sent with a non-OK /provider/v1/messages response */
  messagesRetryAfter?: number
  /** how many consecutive error responses messages serves before falling through to stream */
  messagesErrorCount?: number
  onMessages?: (body: Record<string, unknown>, headers: Record<string, string>) => void
  /** served at GET /registry (npm registry JSON: { "dist-tags": { latest } }) */
  registry?: unknown
  /** served at GET /registry as-is (non-JSON body, e.g. to exercise parse failure) */
  registryRaw?: string
  /** served at GET /models.md (raw command-code models.md text) */
  factsMd?: string
  /** served at GET /cli.mjs (raw command-code CLI bundle); empty when set-but-empty */
  cliStatus?: number
  modalitiesBundle?: string
  /** JSON body served at GET /alpha/whoami (plan detection); 404 when unset */
  whoami?: unknown
  /** status for GET /alpha/whoami (e.g. 500 to exercise the fall-through) */
  whoamiStatus?: number
  /** called with the headers of each GET /alpha/whoami request */
  onWhoami?: (headers: Record<string, string>) => void
  /** JSON body served at GET /alpha/billing/subscriptions (plan identity, issue #159); 404 when unset */
  subscriptions?: unknown
  /** status for GET /alpha/billing/subscriptions (e.g. 500 to exercise the fall-through) */
  subscriptionsStatus?: number
  /** JSON body served at GET /alpha/billing/credits (the plan-identity fallback); 404 when unset */
  credits?: unknown
  /** status for GET /alpha/billing/credits */
  creditsStatus?: number
  /** called with the full request URL (orgId query included) and headers of each
   * GET /alpha/billing/subscriptions request */
  onSubscriptions?: (url: string, headers: Record<string, string>) => void
  /**
   * RSC body served at GET /docs/resources/pricing-limits (the raw flight
   * payload the docs site returns for `RSC: 1` requests — the RSC rides
   * the HTML page URLs, not a /docs/rsc/* route; verified 2026-08-28).
   * 404 when unset; served as `text/x-component` when set. Use the
   * committed `tests/fixtures/rsc-pricing-limits.txt` content for parity
   * with the offline path.
   */
  rscPricing?: string
  /** RSC body served at GET /docs/plans/goat; 404 when unset. */
  rscGoat?: string
  /** RSC body served at GET /docs/plans/pro; 404 when unset. */
  rscPro?: string
  /** HTML served at GET /models-page.html (the models page index, issue #131); 404 when unset. */
  modelsPageHtml?: string
  /** HTML served at GET /model-detail/<slug> (model detail pages, issue #132 cost ladder); 404 when unset. */
  modelDetailPages?: Record<string, string>
  /** status served by all three RSC endpoints when set (e.g. 500 to exercise the 5xx → fixtures fallback). */
  rscStatus?: number
  /** called with the headers of each GET /docs/resources/pricing-limits request */
  onRscPricing?: (headers: Record<string, string>) => void
  /** called with the headers of each GET /docs/plans/goat request */
  onRscGoat?: (headers: Record<string, string>) => void
  /** called with the headers of each GET /docs/plans/pro request */
  onRscPro?: (headers: Record<string, string>) => void
}

export interface MockCcHits {
  generate: number
  models: number
  catalog: number
  chatCompletions: number
  messages: number
  whoami: number
  subscriptions: number
  credits: number
  rscPricing: number
  rscGoat: number
  rscPro: number
  modelsPage: number
}

export function startMockCc(
  options: MockCcOptions = {},
): Promise<{ url: string; close: () => Promise<void>; hits: MockCcHits }> {
  const hits: MockCcHits = {
    generate: 0,
    models: 0,
    catalog: 0,
    chatCompletions: 0,
    messages: 0,
    whoami: 0,
    subscriptions: 0,
    credits: 0,
    rscPricing: 0,
    rscGoat: 0,
    rscPro: 0,
    modelsPage: 0,
  }
  /**
   * Serves an error response for an endpoint: status + error body with an
   * optional Retry-After. `errorsLeft` is the number of consecutive error
   * responses still owed before the endpoint falls through to its SSE stream;
   * `POSITIVE_INFINITY` means always error. Returns true when an error was
   * served (caller must return), false when the request should be served as a
   * stream.
   */
  const serveError = (
    res: import("node:http").ServerResponse,
    errorsLeft: number,
    status: number | undefined,
    retryAfter: number | undefined,
    errorBody: string | undefined,
    fallbackBody: string,
  ): boolean => {
    if (errorsLeft <= 0) return false
    res.writeHead(status ?? 500, {
      "content-type": "application/json",
      ...(retryAfter !== undefined ? { "retry-after": String(retryAfter) } : {}),
    })
    res.end(errorBody ?? fallbackBody)
    return true
  }
  const server: Server = createServer((req, res) => {
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => {
      if (req.url === "/provider/v1/models?view=client") {
        hits.catalog++
        // The client-view catalog decides which models ship
        // (ADR-0024). `catalogRaw`/`catalogStatus` let tests drive the shape
        // failures the refresh must treat as loud (a usable body, a broken one).
        if (options.catalogRaw !== undefined) {
          res.writeHead(options.catalogStatus ?? 200, { "content-type": "text/plain" })
          res.end(options.catalogRaw)
          return
        }
        if (options.catalogStatus !== undefined && options.catalogStatus >= 400) {
          res.writeHead(options.catalogStatus, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: { message: "mock catalog error" } }))
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify(
            options.catalog ?? {
              catalogVersion: "mock-catalog",
              schemaVersion: 1,
              refreshAfterSeconds: 900,
              data: [],
            },
          ),
        )
        return
      }
      if (req.url === "/provider/v1/models") {
        hits.models++
        // The listing API is annotate-only for the refresh pipeline
        // (issue #133): the mock can serve failure modes (status / raw
        // body) so tests can pin that the refresh degrades to a note and
        // still ships the model list with exit 0.
        if (options.modelsRaw !== undefined) {
          res.writeHead(options.modelsStatus ?? 200, { "content-type": "text/plain" })
          res.end(options.modelsRaw)
          return
        }
        if (options.modelsStatus !== undefined && options.modelsStatus >= 400) {
          res.writeHead(options.modelsStatus, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: { message: "mock models error" } }))
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify(options.models ?? { object: "list", data: [] }))
        return
      }
      if (req.url === "/alpha/whoami" && req.method === "GET") {
        hits.whoami++
        options.onWhoami?.((req.headers ?? {}) as Record<string, string>)
        if (options.whoamiStatus !== undefined && options.whoamiStatus >= 400) {
          res.writeHead(options.whoamiStatus, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: { message: "mock whoami error" } }))
          return
        }
        if (options.whoami === undefined) {
          res.writeHead(404)
          res.end("not found")
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify(options.whoami))
        return
      }
      // Billing endpoints (issue #159): the plan identity a `cmd_plan_summary`
      // lookup reads, org-scoped by the whoami org id. The query string
      // (`?orgId=…`) is part of the request, so these match by prefix and hand
      // the full URL to the hook.
      if (req.url?.startsWith("/alpha/billing/subscriptions") && req.method === "GET") {
        hits.subscriptions++
        options.onSubscriptions?.(req.url, (req.headers ?? {}) as Record<string, string>)
        if (options.subscriptionsStatus !== undefined && options.subscriptionsStatus >= 400) {
          res.writeHead(options.subscriptionsStatus, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: { message: "mock subscriptions error" } }))
          return
        }
        if (options.subscriptions === undefined) {
          res.writeHead(404)
          res.end("not found")
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify(options.subscriptions))
        return
      }
      if (req.url?.startsWith("/alpha/billing/credits") && req.method === "GET") {
        hits.credits++
        if (options.creditsStatus !== undefined && options.creditsStatus >= 400) {
          res.writeHead(options.creditsStatus, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: { message: "mock credits error" } }))
          return
        }
        if (options.credits === undefined) {
          res.writeHead(404)
          res.end("not found")
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify(options.credits))
        return
      }
      if (req.url === "/v1/generate" && req.method === "POST") {
        hits.generate++
        options.onGenerate?.(
          body ? (JSON.parse(body) as Record<string, unknown>) : {},
          (req.headers ?? {}) as Record<string, string>,
          body,
        )
        const generateErrorsLeft =
          options.generateErrorCount !== undefined
            ? options.generateErrorCount - (hits.generate - 1)
            : options.status && options.status >= 400
              ? Number.POSITIVE_INFINITY
              : 0
        if (
          serveError(
            res,
            generateErrorsLeft,
            options.status,
            options.retryAfter,
            options.errorBody,
            JSON.stringify({ error: { message: "mock error" } }),
          )
        ) {
          return
        }
        res.writeHead(200, { "content-type": "text/event-stream" })
        const events = options.stream ?? []
        let index = 0
        const timer = setInterval(() => {
          const evt = events[index]
          if (evt === "stall") {
            clearInterval(timer)
            return
          }
          if (evt === "end" || index >= events.length || res.writableEnded) {
            clearInterval(timer)
            res.end()
            return
          }
          res.write(`data: ${JSON.stringify(evt)}\n\n`)
          index++
        }, 5)
        return
      }
      if (req.url === "/provider/v1/chat/completions" && req.method === "POST") {
        hits.chatCompletions++
        options.onChatCompletions?.(
          body ? (JSON.parse(body) as Record<string, unknown>) : {},
          (req.headers ?? {}) as Record<string, string>,
        )
        const chatErrorsLeft =
          options.chatCompletionsErrorCount !== undefined
            ? options.chatCompletionsErrorCount - (hits.chatCompletions - 1)
            : options.chatCompletionsStatus && options.chatCompletionsStatus >= 400
              ? Number.POSITIVE_INFINITY
              : 0
        if (
          serveError(
            res,
            chatErrorsLeft,
            options.chatCompletionsStatus,
            options.chatCompletionsRetryAfter,
            options.chatCompletionsErrorBody,
            JSON.stringify({
              error: { message: "mock chat completions error", type: "invalid_request_error" },
            }),
          )
        ) {
          return
        }
        res.writeHead(200, { "content-type": "text/event-stream" })
        const events = options.chatCompletionsStream ?? []
        let index = 0
        const timer = setInterval(() => {
          const evt = events[index]
          if (evt === "stall") {
            clearInterval(timer)
            return
          }
          if (evt === "end" || index >= events.length || res.writableEnded) {
            clearInterval(timer)
            res.end()
            return
          }
          res.write(`data: ${JSON.stringify(evt)}\n\n`)
          index++
        }, 5)
        return
      }
      if (req.url === "/provider/v1/messages" && req.method === "POST") {
        hits.messages++
        options.onMessages?.(
          body ? (JSON.parse(body) as Record<string, unknown>) : {},
          (req.headers ?? {}) as Record<string, string>,
        )
        const messagesErrorsLeft =
          options.messagesErrorCount !== undefined
            ? options.messagesErrorCount - (hits.messages - 1)
            : options.messagesStatus && options.messagesStatus >= 400
              ? Number.POSITIVE_INFINITY
              : 0
        if (
          serveError(
            res,
            messagesErrorsLeft,
            options.messagesStatus,
            options.messagesRetryAfter,
            options.messagesErrorBody,
            JSON.stringify({
              type: "error",
              error: { type: "invalid_request_error", message: "mock messages error" },
            }),
          )
        ) {
          return
        }
        res.writeHead(200, { "content-type": "text/event-stream" })
        const events = options.messagesStream ?? []
        let index = 0
        const timer = setInterval(() => {
          const evt = events[index]
          if (evt === "stall") {
            clearInterval(timer)
            return
          }
          if (evt === "end" || index >= events.length || res.writableEnded) {
            clearInterval(timer)
            res.end()
            return
          }
          // Anthropic SSE may include event: lines; the mock emits just data: lines
          // The event body already carries its `type`, so the parser can infer the shape.
          res.write(`data: ${JSON.stringify(evt)}\n\n`)
          index++
        }, 5)
        return
      }
      if (req.url === "/registry" && req.method === "GET") {
        if (options.registryRaw !== undefined) {
          res.writeHead(200, { "content-type": "text/plain" })
          res.end(options.registryRaw)
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify(options.registry ?? { "dist-tags": { latest: "9.9.9" } }))
        return
      }
      if (req.url === "/models.md" && req.method === "GET") {
        res.writeHead(200, { "content-type": "text/markdown" })
        res.end(options.factsMd ?? "")
        return
      }
      if (req.url === "/cli.mjs" && req.method === "GET") {
        // `cliStatus` lets tests exercise the enrichment-outage degrade
        // (issue #133: the CLI bundle is modalities enrichment, never a
        // ship gate — an outage must fall back, not exit non-zero).
        if (options.cliStatus !== undefined && options.cliStatus >= 400) {
          res.writeHead(options.cliStatus, { "content-type": "text/javascript" })
          res.end("")
          return
        }
        res.writeHead(200, { "content-type": "text/javascript" })
        res.end(options.modalitiesBundle ?? "")
        return
      }
      // RSC endpoints: serve the docs site's flight payload (the raw text
      // the live site returns for `RSC: 1` requests to the page URLs).
      // 404 when the option is unset so the caller's fallback path is
      // exercised naturally; `rscStatus` overrides the served status
      // (e.g. 500) for fallback tests.
      if (req.url === "/docs/resources/pricing-limits" && req.method === "GET") {
        hits.rscPricing++
        options.onRscPricing?.((req.headers ?? {}) as Record<string, string>)
        if (options.rscStatus !== undefined) {
          res.writeHead(options.rscStatus)
          res.end("error")
          return
        }
        if (options.rscPricing === undefined) {
          res.writeHead(404)
          res.end("not found")
          return
        }
        res.writeHead(200, { "content-type": "text/x-component" })
        res.end(options.rscPricing)
        return
      }
      if (req.url === "/docs/plans/goat" && req.method === "GET") {
        hits.rscGoat++
        options.onRscGoat?.((req.headers ?? {}) as Record<string, string>)
        if (options.rscStatus !== undefined) {
          res.writeHead(options.rscStatus)
          res.end("error")
          return
        }
        if (options.rscGoat === undefined) {
          res.writeHead(404)
          res.end("not found")
          return
        }
        res.writeHead(200, { "content-type": "text/x-component" })
        res.end(options.rscGoat)
        return
      }
      if (req.url === "/docs/plans/pro" && req.method === "GET") {
        hits.rscPro++
        options.onRscPro?.((req.headers ?? {}) as Record<string, string>)
        if (options.rscStatus !== undefined) {
          res.writeHead(options.rscStatus)
          res.end("error")
          return
        }
        if (options.rscPro === undefined) {
          res.writeHead(404)
          res.end("not found")
          return
        }
        res.writeHead(200, { "content-type": "text/x-component" })
        res.end(options.rscPro)
        return
      }
      if (req.url?.startsWith("/model-detail/") && req.method === "GET") {
        const slug = req.url.slice("/model-detail/".length)
        const body = options.modelDetailPages?.[slug]
        if (body === undefined) {
          res.writeHead(404)
          res.end("not found")
          return
        }
        res.writeHead(200, { "content-type": "text/html" })
        res.end(body)
        return
      }
      if (req.url === "/models-page.html" && req.method === "GET") {
        hits.modelsPage++
        if (options.modelsPageHtml === undefined) {
          res.writeHead(404)
          res.end("not found")
          return
        }
        res.writeHead(200, { "content-type": "text/html" })
        res.end(options.modelsPageHtml)
        return
      }
      res.writeHead(404)
      res.end("not found")
    })
  })
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((r) => {
            try {
              ;(server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.()
            } catch {}
            server.close(() => r())
          }),
        hits,
      })
    })
    server.on("error", reject)
  })
}

export function textDelta(text: string): Record<string, unknown> {
  return { type: "text-delta", text }
}
export function reasoningDelta(text: string): Record<string, unknown> {
  return { type: "reasoning-delta", text }
}
export function toolCall(id: string, name: string, input: unknown): Record<string, unknown> {
  return { type: "tool-call", toolCallId: id, toolName: name, input }
}
export function finishEvent(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "finish",
    finishReason: "stop",
    totalUsage: { inputTokens: 10, outputTokens: 4 },
    ...extra,
  }
}
export const eventsEnd = "end" as const

// Provider SSE helpers — OpenAI chat/completions shape and Anthropic messages shape
export function openAIChunk(
  content: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "chatcmpl-test",
    choices: [{ delta: { content }, finish_reason: null }],
    ...extra,
  }
}
export function openAIFinishChunk(
  usage: Record<string, unknown> = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
): Record<string, unknown> {
  return {
    id: "chatcmpl-test",
    choices: [{ delta: {}, finish_reason: "stop" }],
    usage,
  }
}
export function anthropicContentBlockDelta(text: string, index = 0): Record<string, unknown> {
  return { type: "content_block_delta", index, delta: { type: "text_delta", text } }
}
/** The terminal `message_delta`: its `stop_reason` is the pause marker when a
 * turn is continued rather than finished (issue #172). */
export function anthropicMessageDelta(
  usage: Record<string, unknown> = { input_tokens: 10, output_tokens: 5 },
  stopReason = "end_turn",
): Record<string, unknown> {
  return { type: "message_delta", delta: { stop_reason: stopReason }, usage }
}

/**
 * Documented Provider API `403 upgrade_required` body (https://commandcode.ai/docs/provider):
 * "You're on the Go plan, the only plan without API access." Served by the
 * mock under `chatCompletionsStatus: 403`/`messagesStatus: 403` for
 * tests that emulate the issue #56 transport flip.
 */
export function upgradeRequiredBody(): string {
  return JSON.stringify({
    error: {
      code: "upgrade_required",
      message:
        "You're on the Go plan, the only plan without API access. Upgrade to GOAT or higher.",
    },
  })
}

/**
 * The live plan message both Provider API endpoints carry (issue #175): the
 * OpenAI envelope adds `"code":"upgrade_required"`, the Anthropic one says
 * `type: permission_error` and omits the code.
 */
const LIVE_PLAN_MESSAGE =
  "Your Go plan doesn't include API access. Upgrade to Provider or higher at https://commandcode.ai/billing to use these endpoints."

/**
 * The live `403` observed on `/provider/v1/messages` (issue #175): the
 * Anthropic envelope carries `type: permission_error` and the plan phrasing,
 * but **no** `error.code` — `/messages` never emits the code for any 403.
 * Both shapes must flip to the legacy transport.
 */
export function liveMessagesUpgradeBody(): string {
  return JSON.stringify({
    type: "error",
    error: { type: "permission_error", message: LIVE_PLAN_MESSAGE },
  })
}

/**
 * The live `403` observed on `/provider/v1/chat/completions` (issue #175): the
 * same plan message, plus the documented `"code":"upgrade_required"` — the one
 * envelope that reaches the matcher's code branch.
 */
export function liveChatUpgradeBody(): string {
  return JSON.stringify({
    error: { code: "upgrade_required", message: LIVE_PLAN_MESSAGE },
  })
}

/**
 * The live `$1 Go` harness-restriction message (issue #379): the Provider API
 * refuses the Go tier because it is only allowed in Command Code's own
 * harnesses. `/messages` carries the Anthropic envelope without a code, while
 * `/chat/completions` adds `"code":"upgrade_required"`.
 */
const GO_HARNESS_MESSAGE =
  "This method is not allowed. The $1 Go plan can only be used in the Command Code harness: the Command Code CLI, the desktop app and the VS Code extension. Use your subscription in Command Code, upgrade to GOAT or above for API access from other harnesses, or use MOAT to use the API without usage limits, anywhere. See https://commandcode.ai/pricing"

/** The live `/provider/v1/messages` Go harness 403 (issue #379). */
export function goHarnessForbiddenMessagesBody(): string {
  return JSON.stringify({
    type: "error",
    error: { type: "permission_error", message: GO_HARNESS_MESSAGE },
  })
}

/** The live `/provider/v1/chat/completions` Go harness 403 (issue #379). */
export function goHarnessForbiddenChatBody(): string {
  return JSON.stringify({
    error: {
      code: "upgrade_required",
      type: "permission_error",
      message: GO_HARNESS_MESSAGE,
    },
  })
}

/**
 * The version-gate `403` (issue #175): it collides with the plan gate on
 * `code: "upgrade_required"` and is distinguishable only by its `minVersion`
 * field and "out of date" message. It asks for a client update, never a plan
 * change, so it must not flip the session to the legacy transport.
 */
export function versionGateBody(): string {
  return JSON.stringify({
    error: {
      code: "upgrade_required",
      message: "Your Command Code CLI is out of date. Update to 0.18.10 or higher.",
      minVersion: "0.18.10",
    },
  })
}

/**
 * Documented Provider API `422 cmd_zdr_no_providers` body — the model has no
 * ZDR-capable upstream, so a request carrying `x-cmd-zdr: 1` fails (rather
 * than silently falling back to a non-ZDR provider). Served under
 * `chatCompletionsStatus: 422`/`messagesStatus: 422`. It is not handled
 * specially by the transport: it flows through the existing error/redaction
 * pipeline like any other API error (issue #57).
 */
export function zdrNoProvidersBody(): string {
  return JSON.stringify({
    error: {
      code: "cmd_zdr_no_providers",
      message:
        "x-cmd-zdr: 1 was set but the model has no zero-data-retention upstream. Remove the header or pick a different model.",
    },
  })
}

/**
 * Normalizes fetch init.headers (Headers instance, array, or plain object) to
 * a lowercase-keyed record so tests can assert on header values regardless of
 * how the fetch implementation carried them.
 */
export function headersToRecord(headers: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!headers) return out
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key.toLowerCase()] = value
    })
    return out
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) out[key.toLowerCase()] = value
    return out
  }
  for (const [key, value] of Object.entries(headers)) out[key.toLowerCase()] = value
  return out
}
