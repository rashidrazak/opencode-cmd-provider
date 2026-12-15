// tests/provider-parity.test.ts — issue #55
// Go legacy preservation + non-Go zero-leak + shared-layer parity
//
// Proves at the LanguageModel seam (doStream/doGenerate with fetch spies):
//   1. Go-plan traffic stays on the /v1/generate wire format of the golden
//      below (captured from the 6df7653 baseline, re-pinned by issue #173 for
//      the version header and the dropped x-co-flag; volatile fields
//      normalized) — both doStream and doGenerate.
//   2. Non-Go sessions never emit /v1/generate (whole-session fetch spy).
//   3. Shared layers — tools, images, system prompt text, max_tokens,
//      reasoning, usage, redaction, retry/timeout/abort — behave identically on
//      both transports (legacy /v1/generate vs Provider API /provider/v1/*).
//      The Anthropic system block additionally carries the ephemeral cache
//      breakpoint (issue #177), which is provider-path-only by design.
import { createCommandCode } from "../src/provider/index.js"
import {
  anthropicContentBlockDelta,
  anthropicMessageDelta,
  finishEvent,
  headersToRecord,
  openAIChunk,
  openAIFinishChunk,
  textDelta,
  toolCall,
} from "./helpers/mock-cc.js"
import { assert, assertEqual, rejects, run, withEnvVars } from "./harness.js"
import { FACTS_PACKAGE_VERSION } from "../src/catalog/facts.js"
import { assert } from "./harness.js"

type Model = ReturnType<ReturnType<typeof createCommandCode>["languageModel"]>

interface SpyCall {
  url: string
  method: string
  headers: Record<string, string>
  body?: unknown
}

function sseResponse(events: Array<Record<string, unknown> | "end">): Response {
  const enc = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const evt of events) {
        if (evt === "end") break
        controller.enqueue(enc.encode(`data: ${JSON.stringify(evt)}\n\n`))
      }
      controller.close()
    },
  })
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
}

function makeSpy(handler: (call: SpyCall) => Response): { fetch: typeof fetch; calls: SpyCall[] } {
  const calls: SpyCall[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : (input as URL).toString()
    const headers = (init?.headers ?? {}) as Record<string, string>
    const body = init?.body !== undefined ? JSON.parse(String(init.body)) : undefined
    const call: SpyCall = { url, method: (init?.method ?? "GET") as string, headers, body }
    calls.push(call)
    return handler(call)
  }
  return { fetch: fetchImpl, calls }
}

/** Routes Provider API URLs to their configured SSE streams; plan-lookup URLs
 * answer 404, so an accidental routing lookup would fail loudly. */
function providerHandler(
  openAIEvents: Array<Record<string, unknown> | "end">,
  anthropicEvents: Array<Record<string, unknown> | "end">,
): (call: SpyCall) => Response {
  return (call) => {
    if (call.url.includes("/alpha/whoami")) return new Response("not found", { status: 404 })
    if (call.url.includes("/provider/v1/chat/completions")) return sseResponse(openAIEvents)
    if (call.url.includes("/provider/v1/messages")) return sseResponse(anthropicEvents)
    return new Response("not found", { status: 404 })
  }
}

async function collect(
  model: Model,
  options: Record<string, unknown>,
): Promise<Array<Record<string, unknown>>> {
  const result = await model.doStream({
    mode: { type: "regular" },
    ...options,
  } as never)
  const parts: Array<Record<string, unknown>> = []
  const reader = result.stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value as unknown as Record<string, unknown>)
  }
  return parts
}

/** Sets/clears COMMANDCODE_* env vars for the duration of fn, restoring after. */
// --- Legacy wire-format golden (issue #55 acceptance 1) ---
//
// Captured once from the pre-51 baseline (6df7653, release 1.2.2) by running
// the baseline CommandCodeLanguageModel against a fetch spy with the exact
// input below; volatile fields (config.date, config.workingDir,
// config.environment, threadId, x-project-slug) are normalized to
// placeholders. `normalizeLegacyCall` reproduces the normalization on the
// live capture, so assertEqual below is a byte-for-byte comparison against the
// golden below — the baseline shape, with the deliberate re-pins recorded next.
//
// Issue #173 superseded the freeze deliberately, re-pinned here in the same
// commit: `x-co-flag` is gone (it exists nowhere in command-code@1.54.0 and is
// inert), the reported version is the snapshot's command-code build
// (`FACTS_PACKAGE_VERSION`) rather than the pre-#51 literal, because the
// gateway version-gates that header, and the capture now sets the host's
// temperature (0.7) so the golden pins the forwarded value instead of a
// hardcoded one.
const LEGACY_INPUT_TOOLS = [
  {
    type: "function",
    name: "read",
    description: "Read a file",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
] as never

const LEGACY_GOLDEN = {
  url: "https://api.commandcode.ai/v1/generate",
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: "Bearer user_test",
    "User-Agent": "cli",
    "x-command-code-version": FACTS_PACKAGE_VERSION,
    "x-cli-environment": "production",
    "x-cli-surface": "cli",
    "x-project-slug": "<slug>",
    "x-taste-learning": "true",
  },
  body: {
    config: {
      workingDir: "<cwd>",
      date: "<date>",
      environment: "<env>",
      structure: [],
      isGitRepo: false,
      currentBranch: "",
      mainBranch: "",
      gitStatus: "",
      recentCommits: [],
    },
    memory: null,
    taste: null,
    skills: null,
    params: {
      model: "claude-sonnet-5",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        {
          type: "function",
          name: "read",
          description: "Read a file",
          input_schema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      ],
      system: "You are a test.",
      max_tokens: 1000,
      // The host's own value, forwarded (issue #173 — the golden used to pin a
      // hardcoded 0.3 here). The 0.3 fallback for a host that sets none is
      // pinned by the temperature parity test below.
      temperature: 0.7,
      stream: true,
    },
    threadId: "<uuid>",
  },
}

function normalizeLegacyCall(call: SpyCall): unknown {
  const body = call.body as Record<string, unknown>
  const config = body.config as Record<string, unknown>
  config.date = "<date>"
  config.workingDir = "<cwd>"
  config.environment = "<env>"
  body.threadId = "<uuid>"
  const headers = { ...call.headers }
  headers["x-project-slug"] = "<slug>"
  return { url: call.url, method: call.method, headers, body }
}

async function captureLegacyCall(): Promise<{
  call: SpyCall
  parts: Array<Record<string, unknown>>
}> {
  const { fetch, calls } = makeSpy(() => sseResponse([finishEvent()]))
  const provider = createCommandCode({
    apiKey: "user_test",
    baseURL: "https://api.commandcode.ai",
    fetch,
    plan: "go",
  })
  const parts = await collect(provider.languageModel("claude-sonnet-5"), {
    prompt: [
      { role: "system", content: "You are a test." },
      { role: "user", content: "hi" },
    ],
    maxOutputTokens: 1000,
    // The golden's temperature: the host's value, forwarded (issue #173).
    temperature: 0.7,
    tools: LEGACY_INPUT_TOOLS,
  })
  const call = calls.find((c) => c.method === "POST")!
  return { call, parts }
}

// --- Shared fixtures ---

const toolDefs = [
  {
    type: "function",
    name: "read",
    description: "Read a file",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
] as never

const expectedToolParts = [
  { type: "tool-input-start", id: "t1", toolName: "read" },
  { type: "tool-input-delta", id: "t1", delta: '{"path":"a.ts"}' },
  { type: "tool-input-end", id: "t1" },
  { type: "tool-call", toolCallId: "t1", toolName: "read", input: '{"path":"a.ts"}' },
]

const IMAGE_PROMPT = [
  {
    role: "user",
    content: [{ type: "file", data: "aGVsbG8=", mediaType: "image/png" }],
  },
] as never

const SYSTEM_PROMPT = [
  { role: "system", content: "You are a test." },
  { role: "user", content: "hi" },
] as never

run([
  // --- Acceptance 1: Go legacy preservation, byte-for-byte vs pre-51 ---
  [
    "legacy: doStream /v1/generate wire format matches the re-pinned golden (issue #173)",
    async () => {
      const { call, parts } = await captureLegacyCall()
      assertEqual(normalizeLegacyCall(call), LEGACY_GOLDEN)
      // Exact top-level wire keys and header set.
      assertEqual(Object.keys(call.body as object).sort(), [
        "config",
        "memory",
        "params",
        "skills",
        "taste",
        "threadId",
      ])
      assertEqual(Object.keys(call.headers).sort(), [
        "Authorization",
        "Content-Type",
        "User-Agent",
        "x-cli-environment",
        "x-cli-surface",
        "x-command-code-version",
        "x-project-slug",
        "x-taste-learning",
      ])
      assert(
        parts.some((p) => p.type === "finish"),
        "stream completed",
      )
    },
  ],
  [
    "legacy: host-injected call headers cannot override the CLI harness identity (issue #379)",
    async () => {
      // OpenCode's model-request layer passes its own User-Agent and session
      // headers through call options. They must not overwrite the harness
      // identity the Go-plan gate checks, regardless of casing or overlay.
      const { fetch, calls } = makeSpy(() => sseResponse([finishEvent()]))
      const provider = createCommandCode({
        apiKey: "user_test",
        baseURL: "https://api.commandcode.ai",
        fetch,
        plan: "go",
        headers: {
          "User-Agent": "configured-agent",
          "x-cli-environment": "configured-environment",
          "x-custom-header": "kept",
        },
      })
      await collect(provider.languageModel("claude-sonnet-5"), {
        prompt: [{ role: "user", content: "hi" }],
        headers: {
          "User-Agent": "opencode/latest/2.5.1/cli",
          "user-agent": "opencode/lowercase",
          "x-session-id": "ses_test",
          "x-opencode-client": "cli",
          "x-command-code-version": "0.0.1",
          "x-cli-environment": "development",
          "x-cli-surface": "opencode",
        },
      })
      const call = calls.find((c) => c.method === "POST")!
      const headers = headersToRecord(call.headers)
      assertEqual(headers["user-agent"], "cli")
      assertEqual(headers["x-command-code-version"], FACTS_PACKAGE_VERSION)
      assertEqual(headers["x-cli-environment"], "production")
      assertEqual(headers["x-cli-surface"], "cli")
      assertEqual(headers["x-session-id"], "ses_test", "host session header is preserved")
      assertEqual(headers["x-opencode-client"], "cli")
      assertEqual(headers["x-custom-header"], "kept", "unrelated configured headers survive")
    },
  ],
  [
    "legacy: doGenerate emits the same /v1/generate wire format",
    async () => {
      const { fetch, calls } = makeSpy(() => sseResponse([finishEvent()]))
      const model = createCommandCode({
        apiKey: "user_test",
        baseURL: "https://api.commandcode.ai",
        fetch,
        plan: "go",
      }).languageModel("claude-sonnet-5")
      const result = await model.doGenerate({
        prompt: [
          { role: "system", content: "You are a test." },
          { role: "user", content: "hi" },
        ],
        mode: { type: "regular" },
        maxOutputTokens: 1000,
        temperature: 0.7,
        tools: LEGACY_INPUT_TOOLS,
      } as never)
      const call = calls.find((c) => c.method === "POST")!
      assertEqual(normalizeLegacyCall(call), LEGACY_GOLDEN)
      assertEqual(result.finishReason, { unified: "stop", raw: "stop" })
    },
  ],

  // --- Acceptance 2: non-Go zero /v1/generate traffic ---
  [
    "non-Go session: zero /v1/generate traffic across turns, models and doGenerate",
    async () => {
      await withEnvVars(
        {
          COMMANDCODE_PLAN: "goat",
          COMMANDCODE_API_KEY: undefined,
          COMMANDCODE_API_BASE: undefined,
        },
        async () => {
          const { fetch, calls } = makeSpy(
            providerHandler(
              [openAIChunk("hi"), openAIFinishChunk()],
              [anthropicContentBlockDelta("hi"), anthropicMessageDelta()],
            ),
          )
          const provider = createCommandCode({
            apiKey: "k",
            baseURL: "https://api.commandcode.ai",
            fetch,
          })
          // Two turns on the same OpenAI-route model.
          await collect(provider.languageModel("gpt-5.6-terra"), {
            prompt: [{ role: "user", content: "hi" }],
          })
          await collect(provider.languageModel("gpt-5.6-terra"), {
            prompt: [{ role: "user", content: "hi" }],
          })
          // One Anthropic-route model.
          await collect(provider.languageModel("claude-sonnet-5"), {
            prompt: [{ role: "user", content: "hi" }],
          })
          // Non-streaming doGenerate (separate instance).
          await provider.languageModel("gpt-5.6-terra").doGenerate({
            prompt: [{ role: "user", content: "hi" }],
            mode: { type: "regular" },
          } as never)
          const inference = calls.filter((c) => c.method === "POST")
          assertEqual(
            inference.filter((c) => c.url.includes("/v1/generate")).length,
            0,
            "zero /v1/generate in the whole session",
          )
          assertEqual(
            inference.filter((c) => c.url.includes("/provider/v1/chat/completions")).length,
            3,
          )
          assertEqual(inference.filter((c) => c.url.includes("/provider/v1/messages")).length, 1)
          assertEqual(
            calls.filter(
              (c) => c.url.includes("/alpha/whoami") || c.url.includes("/alpha/billing/"),
            ).length,
            0,
            "no plan lookup on the inference path (routing is pin-only)",
          )
        },
      )
    },
  ],

  // --- Acceptance 3: shared-layer parity ---
  [
    "parity: tool definitions are schema-identical on all three transports",
    async () => {
      // legacy
      {
        const { fetch, calls } = makeSpy((call) => {
          if (call.url.includes("/v1/generate")) return sseResponse([finishEvent()])
          return new Response("not found", { status: 404 })
        })
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch, plan: "go" })
        await collect(provider.languageModel("claude-sonnet-5"), {
          prompt: [{ role: "user", content: "use a tool" }],
          tools: toolDefs,
        })
        const body = calls[0].body as { params: { tools: unknown[] } }
        const tools = body.params.tools as Array<Record<string, unknown>>
        assertEqual(tools.length, 1)
        assertEqual(tools[0].type, "function")
        assertEqual(tools[0].name, "read")
        assertEqual(tools[0].description, "Read a file")
        const legacySchema = JSON.stringify(tools[0].input_schema)
        // OpenAI + Anthropic
        await withEnvVars({ COMMANDCODE_PLAN: "goat" }, async () => {
          const { fetch: f2, calls: c2 } = makeSpy(
            providerHandler(
              [openAIChunk("hi"), openAIFinishChunk()],
              [anthropicContentBlockDelta("hi"), anthropicMessageDelta()],
            ),
          )
          const p2 = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch: f2 })
          await collect(p2.languageModel("gpt-5.6-terra"), {
            prompt: [{ role: "user", content: "use a tool" }],
            tools: toolDefs,
          })
          const oaBody = c2.find((c) => c.url.includes("chat/completions"))!.body as {
            tools: Array<{
              type: string
              function: { name: string; description: string; parameters: unknown }
            }>
          }
          assertEqual(oaBody.tools.length, 1)
          assertEqual(oaBody.tools[0].type, "function")
          assertEqual(oaBody.tools[0].function.name, "read")
          assertEqual(oaBody.tools[0].function.description, "Read a file")
          assertEqual(JSON.stringify(oaBody.tools[0].function.parameters), legacySchema)
          await collect(p2.languageModel("claude-sonnet-5"), {
            prompt: [{ role: "user", content: "use a tool" }],
            tools: toolDefs,
          })
          const antBody = c2.find((c) => c.url.includes("/messages"))!.body as {
            tools: Array<{ name: string; description: string; input_schema: unknown }>
          }
          assertEqual(antBody.tools.length, 1)
          assertEqual(antBody.tools[0].name, "read")
          assertEqual(antBody.tools[0].description, "Read a file")
          assertEqual(JSON.stringify(antBody.tools[0].input_schema), legacySchema)
        })
      }
    },
  ],
  [
    "parity: tool-call parts identical on legacy, OpenAI and Anthropic streams",
    async () => {
      const legacyParts = await (async () => {
        const { fetch } = makeSpy((call) => {
          if (call.url.includes("/v1/generate"))
            return sseResponse([
              toolCall("t1", "read", { path: "a.ts" }),
              finishEvent({ finishReason: "tool_use" }),
            ])
          return new Response("not found", { status: 404 })
        })
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch, plan: "go" })
        return collect(provider.languageModel("claude-sonnet-5"), {
          prompt: [{ role: "user", content: "use a tool" }],
        })
      })()
      const toolParts = (parts: Array<Record<string, unknown>>) =>
        parts.filter((p) => p.type !== "finish")
      assertEqual(toolParts(legacyParts), expectedToolParts)

      await withEnvVars({ COMMANDCODE_PLAN: "goat" }, async () => {
        // OpenAI single-chunk tool call
        {
          const { fetch } = makeSpy(
            providerHandler(
              [
                openAIChunk("", {
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            id: "t1",
                            type: "function",
                            function: { name: "read", arguments: '{"path":"a.ts"}' },
                          },
                        ],
                      },
                      finish_reason: null,
                    },
                  ],
                }),
                openAIFinishChunk(),
              ],
              [anthropicContentBlockDelta("hi"), anthropicMessageDelta()],
            ),
          )
          const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch })
          const parts = await collect(provider.languageModel("gpt-5.6-terra"), {
            prompt: [{ role: "user", content: "use a tool" }],
          })
          assertEqual(toolParts(parts), expectedToolParts)
        }
        // OpenAI multi-chunk tool call (fragmented arguments)
        {
          const { fetch } = makeSpy(
            providerHandler(
              [
                openAIChunk("", {
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          { id: "t1", type: "function", function: { name: "read", arguments: "" } },
                        ],
                      },
                      finish_reason: null,
                    },
                  ],
                }),
                openAIChunk("", {
                  choices: [
                    {
                      delta: { tool_calls: [{ index: 0, function: { arguments: '{"path"' } }] },
                      finish_reason: null,
                    },
                  ],
                }),
                openAIChunk("", {
                  choices: [
                    {
                      delta: { tool_calls: [{ index: 0, function: { arguments: ':"a.ts"}' } }] },
                      finish_reason: null,
                    },
                  ],
                }),
                openAIFinishChunk(),
              ],
              [anthropicContentBlockDelta("hi"), anthropicMessageDelta()],
            ),
          )
          const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch })
          const parts = await collect(provider.languageModel("gpt-5.6-terra"), {
            prompt: [{ role: "user", content: "use a tool" }],
          })
          const start = parts.find((p) => p.type === "tool-input-start")
          const end = parts.find((p) => p.type === "tool-input-end")
          const call = parts.find((p) => p.type === "tool-call")
          assertEqual(start, expectedToolParts[0])
          assertEqual(end, expectedToolParts[2])
          assertEqual(call, expectedToolParts[3])
          const deltas = parts
            .filter((p) => p.type === "tool-input-delta")
            .map((p) => (p as { delta: string }).delta)
            .join("")
          assertEqual(deltas, '{"path":"a.ts"}')
        }
        // Anthropic tool_use block
        {
          const { fetch } = makeSpy(
            providerHandler(
              [openAIChunk("hi"), openAIFinishChunk()],
              [
                {
                  type: "content_block_start",
                  index: 0,
                  content_block: { type: "tool_use", id: "t1", name: "read" },
                },
                {
                  type: "content_block_delta",
                  index: 0,
                  delta: { type: "input_json_delta", partial_json: '{"path":"a.ts"}' },
                },
                { type: "content_block_stop", index: 0 },
                anthropicMessageDelta(),
              ],
            ),
          )
          const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch })
          const parts = await collect(provider.languageModel("claude-sonnet-5"), {
            prompt: [{ role: "user", content: "use a tool" }],
          })
          assertEqual(toolParts(parts), expectedToolParts)
        }
      })
    },
  ],
  [
    "parity: vision model forwards image input on all three transports",
    async () => {
      // legacy: claude-sonnet-5 (vision) with allowImages = modelSupportsImageInput
      {
        const { fetch, calls } = makeSpy((call) => {
          if (call.url.includes("/v1/generate")) return sseResponse([finishEvent()])
          return new Response("not found", { status: 404 })
        })
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch, plan: "go" })
        await collect(provider.languageModel("claude-sonnet-5"), { prompt: IMAGE_PROMPT })
        const body = calls[0].body as { params: { messages: Array<{ content: unknown }> } }
        const content = (body.params.messages[0].content as Array<Record<string, unknown>>)[0]
        assertEqual(content.type, "image")
        assertEqual(content.image, "data:image/png;base64,aGVsbG8=")
        assertEqual(content.mimeType, "image/png")
      }
      await withEnvVars({ COMMANDCODE_PLAN: "goat" }, async () => {
        // OpenAI shape
        {
          const { fetch, calls } = makeSpy(
            providerHandler(
              [openAIChunk("hi"), openAIFinishChunk()],
              [anthropicContentBlockDelta("hi"), anthropicMessageDelta()],
            ),
          )
          const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch })
          await collect(provider.languageModel("gpt-5.6-terra"), { prompt: IMAGE_PROMPT })
          const body = calls.find((c) => c.url.includes("chat/completions"))!.body as {
            messages: Array<{ content: unknown }>
          }
          const content = (body.messages[0].content as Array<Record<string, unknown>>)[0]
          assertEqual(content.type, "image_url")
          assertEqual((content.image_url as { url: string }).url, "data:image/png;base64,aGVsbG8=")
        }
        // Anthropic shape
        {
          const { fetch, calls } = makeSpy(
            providerHandler(
              [openAIChunk("hi"), openAIFinishChunk()],
              [anthropicContentBlockDelta("hi"), anthropicMessageDelta()],
            ),
          )
          const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch })
          await collect(provider.languageModel("claude-sonnet-5"), { prompt: IMAGE_PROMPT })
          const body = calls.find((c) => c.url.includes("/messages"))!.body as {
            messages: Array<{ content: unknown }>
          }
          const content = (body.messages[0].content as Array<Record<string, unknown>>)[0]
          assertEqual(content.type, "image")
          const source = content.source as Record<string, unknown>
          assertEqual(source.type, "base64")
          assertEqual(source.media_type, "image/png")
          assertEqual(source.data, "aGVsbG8=")
        }
      })
    },
  ],
  [
    "parity: text-only model rejects image input identically on both transports",
    async () => {
      const message = /Selected Command Code model does not support image content in user messages/
      // legacy
      {
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", plan: "go" })
        await rejects(
          provider.languageModel("deepseek/deepseek-v4-pro").doStream({
            prompt: IMAGE_PROMPT,
            mode: { type: "regular" },
          } as never),
          message,
        )
      }
      // provider (OpenAI route; claude-* are all vision, so Anthropic route is
      // unreachable for this case — the shared assertTextOnlyMessages helper
      // covers it at the codec seam in provider-codecs.test.ts)
      await withEnvVars({ COMMANDCODE_PLAN: "goat" }, async () => {
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x" })
        await rejects(
          provider.languageModel("deepseek/deepseek-v4-pro").doStream({
            prompt: IMAGE_PROMPT,
            mode: { type: "regular" },
          } as never),
          message,
        )
      })
    },
  ],
  [
    "parity: the same system prompt text lands on all three transports",
    async () => {
      // The text is shared; the wire shape is not. The Provider API's Anthropic
      // body wraps it in the cache-breakpoint block (issue #177), while the
      // legacy body keeps its plain string.
      // legacy params.system
      {
        const { fetch, calls } = makeSpy((call) => {
          if (call.url.includes("/v1/generate")) return sseResponse([finishEvent()])
          return new Response("not found", { status: 404 })
        })
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch, plan: "go" })
        await collect(provider.languageModel("claude-sonnet-5"), { prompt: SYSTEM_PROMPT })
        const body = calls[0].body as { params: { system: unknown } }
        assertEqual(body.params.system, "You are a test.")
      }
      await withEnvVars({ COMMANDCODE_PLAN: "goat" }, async () => {
        const { fetch, calls } = makeSpy(
          providerHandler(
            [openAIChunk("hi"), openAIFinishChunk()],
            [anthropicContentBlockDelta("hi"), anthropicMessageDelta()],
          ),
        )
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch })
        await collect(provider.languageModel("gpt-5.6-terra"), { prompt: SYSTEM_PROMPT })
        const oa = calls.find((c) => c.url.includes("chat/completions"))!.body as {
          messages: Array<{ role: string; content: unknown }>
        }
        assertEqual(oa.messages[0].role, "system")
        assertEqual(oa.messages[0].content, "You are a test.")
        await collect(provider.languageModel("claude-sonnet-5"), { prompt: SYSTEM_PROMPT })
        const ant = calls.find((c) => c.url.includes("/messages"))!.body as {
          system: Array<{ type: string; text: string; cache_control?: { type: string } }>
          messages: Array<{ role: string }>
        }
        // The same text lands on the Anthropic transport, wrapped in the block
        // that carries the cache breakpoint (issue #177): parity is about the
        // prompt text, and the breakpoint is provider-path-only.
        assertEqual(ant.system.map((block) => block.text).join("\n"), "You are a test.")
        assertEqual(ant.system[0].cache_control, { type: "ephemeral" })
        assert(
          !ant.messages.some((m) => m.role === "system"),
          "no system role in anthropic messages",
        )
      })
    },
  ],
  [
    "parity: max_tokens capped at 64_000 on all three transports",
    async () => {
      const cases: Array<[number | undefined, number]> = [
        [undefined, 64000],
        [100000, 64000],
        [1000, 1000],
      ]
      // legacy params.max_tokens
      {
        const { fetch, calls } = makeSpy((call) => {
          if (call.url.includes("/v1/generate")) return sseResponse([finishEvent()])
          return new Response("not found", { status: 404 })
        })
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch, plan: "go" })
        const model = provider.languageModel("claude-sonnet-5")
        for (const [requested, expected] of cases) {
          await collect(model, {
            prompt: [{ role: "user", content: "hi" }],
            ...(requested !== undefined ? { maxOutputTokens: requested } : {}),
          })
          const body = calls[calls.length - 1].body as { params: { max_tokens: unknown } }
          assertEqual(body.params.max_tokens, expected, `legacy max_tokens for ${requested}`)
        }
      }
      await withEnvVars({ COMMANDCODE_PLAN: "goat" }, async () => {
        const { fetch, calls } = makeSpy(
          providerHandler(
            [openAIChunk("hi"), openAIFinishChunk()],
            [anthropicContentBlockDelta("hi"), anthropicMessageDelta()],
          ),
        )
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch })
        for (const [requested, expected] of cases) {
          const opts = {
            prompt: [{ role: "user", content: "hi" }],
            ...(requested !== undefined ? { maxOutputTokens: requested } : {}),
          }
          await collect(provider.languageModel("gpt-5.6-terra"), opts)
          const oa = calls.filter((c) => c.url.includes("chat/completions")).at(-1)!.body as {
            max_tokens: unknown
          }
          assertEqual(oa.max_tokens, expected, `openAI max_tokens for ${requested}`)
          await collect(provider.languageModel("claude-sonnet-5"), opts)
          const ant = calls.filter((c) => c.url.includes("/messages")).at(-1)!.body as {
            max_tokens: unknown
          }
          assertEqual(ant.max_tokens, expected, `anthropic max_tokens for ${requested}`)
        }
      })
    },
  ],
  [
    "parity: the host's temperature is forwarded on all three transports (legacy keeps its 0.3 default)",
    async () => {
      // Issue #173: the host's call options carry `temperature` (v1's
      // `chat.params` hook, v2's settings) and the legacy body used to ignore
      // it in favour of a hardcoded 0.3. Legacy now forwards it and falls back
      // to 0.3 only when the host sets none; the Provider API bodies forward
      // the value only, because upstream's own builders omit the field and
      // Anthropic rejects a temperature alongside extended thinking.
      // legacy
      {
        const { fetch, calls } = makeSpy((call) => {
          if (call.url.includes("/v1/generate")) return sseResponse([finishEvent()])
          return new Response("not found", { status: 404 })
        })
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch, plan: "go" })
        const model = provider.languageModel("claude-sonnet-5")
        const temperatureOf = (call: SpyCall) =>
          (call.body as { params: { temperature?: unknown } }).params.temperature
        await collect(model, { prompt: [{ role: "user", content: "hi" }], temperature: 0.7 })
        assertEqual(temperatureOf(calls[0]), 0.7, "legacy forwards the host's temperature")
        // 0 is a value, not an absent one.
        await collect(model, { prompt: [{ role: "user", content: "hi" }], temperature: 0 })
        assertEqual(temperatureOf(calls[1]), 0, "legacy forwards a temperature of 0")
        await collect(model, { prompt: [{ role: "user", content: "hi" }] })
        assertEqual(temperatureOf(calls[2]), 0.3, "legacy falls back to 0.3 when unset")
      }
      await withEnvVars({ COMMANDCODE_PLAN: "goat" }, async () => {
        const { fetch, calls } = makeSpy(
          providerHandler(
            [openAIChunk("hi"), openAIFinishChunk()],
            [anthropicContentBlockDelta("hi"), anthropicMessageDelta()],
          ),
        )
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch })
        const prompt = [{ role: "user", content: "hi" }]
        await collect(provider.languageModel("gpt-5.6-terra"), { prompt, temperature: 0.7 })
        const oa = calls.find((c) => c.url.includes("chat/completions"))!.body as {
          temperature?: unknown
        }
        assertEqual(oa.temperature, 0.7, "OpenAI body forwards the host's temperature")
        await collect(provider.languageModel("claude-sonnet-5"), { prompt, temperature: 0.7 })
        const ant = calls.find((c) => c.url.includes("/messages"))!.body as {
          temperature?: unknown
        }
        assertEqual(ant.temperature, 0.7, "Anthropic body forwards the host's temperature")
        // Unset means absent — never an invented default.
        await collect(provider.languageModel("gpt-5.6-terra"), { prompt })
        const oaUnset = calls.filter((c) => c.url.includes("chat/completions")).at(-1)!.body as {
          temperature?: unknown
        }
        assert(!("temperature" in oaUnset), "no temperature when the host sets none (OpenAI)")
        await collect(provider.languageModel("claude-sonnet-5"), { prompt })
        const antUnset = calls.filter((c) => c.url.includes("/messages")).at(-1)!.body as {
          temperature?: unknown
        }
        assert(!("temperature" in antUnset), "no temperature when the host sets none (Anthropic)")
      })
    },
  ],
  [
    "parity: reasoning-effort mapping identical on all three transports",
    async () => {
      // NB: block-bodied form — a parenthesized object-literal arrow followed
      // by a bare `{ ... }` block confuses the TypeScript parser (TS1005).
      const withEffort = (effort: string): Record<string, unknown> => {
        return { commandcode: { reasoningEffort: effort } }
      }
      // legacy
      {
        const { fetch, calls } = makeSpy((call) => {
          if (call.url.includes("/v1/generate")) return sseResponse([finishEvent()])
          return new Response("not found", { status: 404 })
        })
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch, plan: "go" })
        const model = provider.languageModel("claude-sonnet-5")
        await collect(model, {
          prompt: [{ role: "user", content: "hi" }],
          providerOptions: withEffort("high"),
        })
        const body = calls[0].body as { params: { reasoning_effort?: unknown } }
        assertEqual(body.params.reasoning_effort, "high")
        await collect(model, {
          prompt: [{ role: "user", content: "hi" }],
          providerOptions: withEffort("off"),
        })
        assert(
          !("reasoning_effort" in (calls[1].body as { params: object }).params),
          "off not sent on legacy",
        )
        await collect(model, {
          prompt: [{ role: "user", content: "hi" }],
          providerOptions: withEffort("minimal"),
        })
        assertEqual(
          (calls[2].body as { params: { reasoning_effort?: unknown } }).params.reasoning_effort,
          "low",
          "minimal snaps to the nearest advertised level on legacy (ADR-0019)",
        )
      }
      await withEnvVars({ COMMANDCODE_PLAN: "goat" }, async () => {
        const { fetch, calls } = makeSpy(
          providerHandler(
            [openAIChunk("hi"), openAIFinishChunk()],
            [anthropicContentBlockDelta("hi"), anthropicMessageDelta()],
          ),
        )
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch })
        await collect(provider.languageModel("gpt-5.6-terra"), {
          prompt: [{ role: "user", content: "hi" }],
          providerOptions: withEffort("high"),
        })
        const oa = calls.find((c) => c.url.includes("chat/completions"))!.body as {
          reasoning_effort?: unknown
        }
        assertEqual(oa.reasoning_effort, "high")
        await collect(provider.languageModel("claude-sonnet-5"), {
          prompt: [{ role: "user", content: "hi" }],
          providerOptions: withEffort("high"),
        })
        const ant = calls.find((c) => c.url.includes("/messages"))!.body as {
          reasoning_effort?: unknown
        }
        assertEqual(ant.reasoning_effort, "high")
        await collect(provider.languageModel("gpt-5.6-terra"), {
          prompt: [{ role: "user", content: "hi" }],
          providerOptions: withEffort("minimal"),
        })
        const oaOff = calls.filter((c) => c.url.includes("chat/completions")).at(-1)!.body as {
          reasoning_effort?: unknown
        }
        assertEqual(
          oaOff.reasoning_effort,
          "low",
          "minimal snaps to the nearest advertised level on OpenAI (ADR-0019)",
        )
        await collect(provider.languageModel("claude-sonnet-5"), {
          prompt: [{ role: "user", content: "hi" }],
          providerOptions: withEffort("minimal"),
        })
        const antSnap = calls.filter((c) => c.url.includes("/messages")).at(-1)!.body as {
          reasoning_effort?: unknown
        }
        assertEqual(
          antSnap.reasoning_effort,
          "low",
          "minimal snaps to the nearest advertised level on Anthropic (ADR-0019)",
        )
        await collect(provider.languageModel("claude-sonnet-5"), {
          prompt: [{ role: "user", content: "hi" }],
          providerOptions: withEffort("off"),
        })
        const antOff = calls.filter((c) => c.url.includes("/messages")).at(-1)!.body as {
          reasoning_effort?: unknown
        }
        assert(!("reasoning_effort" in antOff), "off not sent on Anthropic")
      })
    },
  ],
  [
    "parity: same usage on all three transports",
    async () => {
      const expectedUsage = {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 4, text: 4, reasoning: 0 },
      }
      const finishOf = (parts: Array<Record<string, unknown>>) =>
        parts.find((p) => p.type === "finish") as { usage?: unknown }
      // legacy
      {
        const { fetch } = makeSpy((call) => {
          if (call.url.includes("/v1/generate")) return sseResponse([finishEvent()])
          return new Response("not found", { status: 404 })
        })
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch, plan: "go" })
        const parts = await collect(provider.languageModel("claude-sonnet-5"), {
          prompt: [{ role: "user", content: "hi" }],
        })
        assertEqual(finishOf(parts).usage, expectedUsage)
      }
      await withEnvVars({ COMMANDCODE_PLAN: "goat" }, async () => {
        // OpenAI
        {
          const { fetch } = makeSpy(
            providerHandler(
              [openAIChunk("hi"), openAIFinishChunk({ prompt_tokens: 10, completion_tokens: 4 })],
              [anthropicContentBlockDelta("hi"), anthropicMessageDelta()],
            ),
          )
          const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch })
          const parts = await collect(provider.languageModel("gpt-5.6-terra"), {
            prompt: [{ role: "user", content: "hi" }],
          })
          assertEqual(finishOf(parts).usage, expectedUsage)
        }
        // Anthropic
        {
          const { fetch } = makeSpy(
            providerHandler(
              [openAIChunk("hi"), openAIFinishChunk()],
              [
                anthropicContentBlockDelta("hi"),
                anthropicMessageDelta({ input_tokens: 10, output_tokens: 4 }),
              ],
            ),
          )
          const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch })
          const parts = await collect(provider.languageModel("claude-sonnet-5"), {
            prompt: [{ role: "user", content: "hi" }],
          })
          assertEqual(finishOf(parts).usage, expectedUsage)
        }
      })
    },
  ],

  // --- Acceptance 4: redaction + retry/timeout/abort parity ---
  [
    "parity: leaked API key in error body is redacted identically on all three transports",
    async () => {
      const secret = "user_abcdefgh1234"
      const sk = "sk-1234567890abcdef1234567890abcdef"
      const errorBody = JSON.stringify({
        error: { message: `401 unauthorized: Bearer ${secret} with ${sk}` },
      })
      // Legacy needs an explicit plan:"go"; the provider endpoints resolve to
      // the Provider API via COMMANDCODE_PLAN=goat (set by the caller), with
      // the model routed per endpoint (claude-* → /messages, else
      // /chat/completions).
      const errorPartOf = async (url: string, plan: string | undefined): Promise<string> => {
        const { fetch } = makeSpy(
          () =>
            new Response(errorBody, {
              status: 401,
              headers: { "content-type": "application/json" },
            }),
        )
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch, plan })
        const modelId = url.includes("chat/completions") ? "gpt-5.6-terra" : "claude-sonnet-5"
        const parts = await collect(provider.languageModel(modelId), {
          prompt: [{ role: "user", content: "hi" }],
        })
        const err = parts.find((p) => p.type === "error") as { error?: Error }
        assert(err, `error part for ${url}`)
        const message = err.error!.message
        assert(!message.includes(secret), `no user token leak (${url})`)
        assert(!message.includes(sk), `no sk leak (${url})`)
        assert(message.includes("[redacted]"), `redacted marker (${url})`)
        // The URL is transport-specific and now part of the message (#326), so
        // parity is compared on the provider wording alone.
        assert(
          message.includes(`(POST https://x${url}, credential: Host connection)`),
          `message names the request URL and credential (${url}): ${message}`,
        )
        return message
      }
      const withoutUrl = (message: string) => message.replace(/ \(POST [^)]*\)$/, "")
      const legacyMsg = await errorPartOf("/v1/generate", "go")
      await withEnvVars({ COMMANDCODE_PLAN: "goat" }, async () => {
        const oaMsg = await errorPartOf("/provider/v1/chat/completions", undefined)
        const antMsg = await errorPartOf("/provider/v1/messages", undefined)
        assertEqual(withoutUrl(oaMsg), withoutUrl(legacyMsg))
        assertEqual(withoutUrl(antMsg), withoutUrl(legacyMsg))
      })
    },
  ],
  [
    "parity: retryable 429 with Retry-After retries on all three transports",
    async () => {
      // legacy needs an explicit plan:"go"; the provider endpoints resolve to
      // the Provider API via COMMANDCODE_PLAN=goat (set by the caller). Model
      // choice must match per-model routing: claude-* → /messages, else
      // /chat/completions.
      const modelFor = (endpoint: string) =>
        endpoint.includes("chat/completions") ? "gpt-5.6-terra" : "claude-sonnet-5"
      const runRetry = async (endpoint: string, plan: string | undefined): Promise<number> => {
        let attempts = 0
        const { fetch, calls } = makeSpy(() => {
          attempts++
          if (attempts === 1) {
            return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
              status: 429,
              headers: { "content-type": "application/json", "retry-after": "0" },
            })
          }
          if (endpoint === "/v1/generate") return sseResponse([finishEvent()])
          if (endpoint.includes("chat/completions"))
            return sseResponse([openAIChunk("hi"), openAIFinishChunk()])
          return sseResponse([anthropicContentBlockDelta("hi"), anthropicMessageDelta()])
        })
        const provider = createCommandCode({
          apiKey: "k",
          baseURL: "https://x",
          fetch,
          plan,
          maxRetries: 1,
        })
        const parts = await collect(provider.languageModel(modelFor(endpoint)), {
          prompt: [{ role: "user", content: "hi" }],
        })
        assert(
          parts.some((p) => p.type === "finish"),
          `finish after retry (${endpoint})`,
        )
        return calls.filter((c) => c.url.includes(endpoint)).length
      }
      assertEqual(await runRetry("/v1/generate", "go"), 2)
      await withEnvVars({ COMMANDCODE_PLAN: "goat" }, async () => {
        assertEqual(await runRetry("/provider/v1/chat/completions", undefined), 2)
        assertEqual(await runRetry("/provider/v1/messages", undefined), 2)
      })
    },
  ],
  [
    "parity: non-retryable 400 is not retried on either transport",
    async () => {
      // Stream-level retries only happen while attempts remain; with the
      // default maxRetries (0) a 400 must surface after exactly one request.
      const runOnce = async (
        endpoint: string,
        plan: string | undefined,
      ): Promise<{ calls: number; message: string }> => {
        const { fetch, calls } = makeSpy(
          () =>
            new Response(JSON.stringify({ error: { message: "bad request" } }), {
              status: 400,
              headers: { "content-type": "application/json" },
            }),
        )
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch, plan })
        const modelId = endpoint.includes("chat/completions") ? "gpt-5.6-terra" : "claude-sonnet-5"
        const parts = await collect(provider.languageModel(modelId), {
          prompt: [{ role: "user", content: "hi" }],
        })
        const err = parts.find((p) => p.type === "error") as { error?: Error }
        return {
          calls: calls.filter((c) => c.url.includes(endpoint)).length,
          message: err.error?.message ?? "",
        }
      }
      const legacy = await runOnce("/v1/generate", "go")
      assertEqual(legacy.calls, 1)
      assert(legacy.message.includes("(POST https://x/v1/generate)"), legacy.message)
      await withEnvVars({ COMMANDCODE_PLAN: "goat" }, async () => {
        const providerResult = await runOnce("/provider/v1/chat/completions", undefined)
        assertEqual(providerResult.calls, 1)
        assert(
          providerResult.message.includes("(POST https://x/provider/v1/chat/completions)"),
          providerResult.message,
        )
        const withoutUrl = (message: string) => message.replace(/ \(POST [^)]*\)$/, "")
        assertEqual(withoutUrl(providerResult.message), withoutUrl(legacy.message))
      })
    },
  ],
  [
    "parity: timeoutMs applies on both transports",
    async () => {
      const neverResolvingFetch: typeof fetch = (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          )
        })
      const runTimeout = async (plan: string | undefined, modelId: string): Promise<string> => {
        const provider = createCommandCode({
          apiKey: "k",
          baseURL: "https://x",
          fetch: neverResolvingFetch,
          plan,
          timeout: 30,
          // The subject is the timeout's wording, not the ladder: pin the
          // budget off so each transport answers on its first attempt (the
          // ladder's own timeout replay is pinned in tests/provider-retry.test.ts).
          maxRetries: 0,
        })
        const parts = await collect(provider.languageModel(modelId), {
          prompt: [{ role: "user", content: "hi" }],
        })
        const err = parts.find((p) => p.type === "error") as { error?: Error }
        assert(err, "error part on timeout")
        return err.error!.message
      }
      const legacyMsg = await runTimeout("go", "claude-sonnet-5")
      assert(legacyMsg.includes("timed out after 30ms"), legacyMsg)
      await withEnvVars({ COMMANDCODE_PLAN: "goat" }, async () => {
        const oaMsg = await runTimeout(undefined, "gpt-5.6-terra")
        assert(oaMsg.includes("timed out after 30ms"), oaMsg)
        assertEqual(oaMsg, legacyMsg)
      })
    },
  ],
  [
    "parity: abort mid-stream surfaces an aborted error part on both transports",
    async () => {
      // Each transport must see its own wire shape so the first part actually
      // arrives; the stream then stalls so the outer abort interrupts the read.
      const stalledSse = (call: SpyCall): Response => {
        const enc = new TextEncoder()
        const event = call.url.includes("/v1/generate") ? textDelta("hi") : openAIChunk("hi")
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(enc.encode(`data: ${JSON.stringify(event)}\n\n`))
            // never close — the outer abort must interrupt the read
          },
        })
        return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      const runAbort = async (plan: string | undefined, modelId: string): Promise<string> => {
        const { fetch } = makeSpy((call) => stalledSse(call))
        const provider = createCommandCode({ apiKey: "k", baseURL: "https://x", fetch, plan })
        const controller = new AbortController()
        const result = await provider.languageModel(modelId).doStream({
          prompt: [{ role: "user", content: "hi" }],
          mode: { type: "regular" },
          abortSignal: controller.signal,
        } as never)
        const reader = result.stream.getReader()
        // Guard against a silently-hanging first read (wrong wire shape would
        // otherwise exit the suite with no failure once the loop drains).
        const first = await Promise.race([
          reader.read(),
          new Promise<never>((_resolve, reject) =>
            setTimeout(() => reject(new Error("abort test: first part never arrived")), 5000),
          ),
        ])
        assert(
          (first.value as { type?: string }).type === "text-start" ||
            (first.value as { type?: string }).type === "text-delta",
          `expected text part, got ${(first.value as { type?: string }).type}`,
        )
        controller.abort()
        const rest: Array<Record<string, unknown>> = []
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          rest.push(value as unknown as Record<string, unknown>)
        }
        const err = rest.find((p) => p.type === "error") as { error?: Error }
        assert(err, "aborted error part")
        return err.error!.message
      }
      const legacyMsg = await runAbort("go", "claude-sonnet-5")
      assertEqual(legacyMsg, "The operation was aborted")
      await withEnvVars({ COMMANDCODE_PLAN: "goat" }, async () => {
        const oaMsg = await runAbort(undefined, "gpt-5.6-terra")
        assertEqual(oaMsg, legacyMsg)
      })
    },
  ],
])
