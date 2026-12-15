# ADR-0016: The OpenAI dialect replays assistant reasoning in history

Status: accepted

## Context

The Provider API's OpenAI dialect (`POST /provider/v1/chat/completions`) serves
every non-claude model, and the reasoning models on it emit their chain of
thought as `reasoning_content` — the stream parser already reads it
(`delta.reasoning` / `delta.reasoning_content`). The request codec, however,
dropped every reasoning part from assistant history: only text and completed
tool calls went back as context. In any tool-use continuation the model was
shown its own previous turn with the thinking erased.

Upstream contracts run the other way:

- **DeepSeek V4.x** (thinking mode): when the request carries `tools`, every
  later request must replay the full prior `reasoning_content`, even for turns
  that made no tool call — the official Thinking Mode guide documents an HTTP
  400 without it. (Without tools the field is ignored, so replaying it is
  harmless.)
- **GLM-5.3**: thinking is always on, and "thinking blocks should be explicitly
  preserved and returned together with the tool results"; preserved thinking
  also improves cache hit rates. Qualification: Z.ai documents preserved
  thinking as default-on on its Coding Plan endpoint; the standard API endpoint
  defaults to stripping it unless the caller passes `clear_thinking: false`.
  Which behavior Command Code's Provider API applies server-side is not
  published; replaying the field is the conservative choice on either.
- **Qwen 3.8 Max**: preserved thinking is on by default; "include the
  assistant's `reasoning_content` when sending tool results back. Omitting it
  degrades accuracy."

The drop predated these models and matched the Anthropic dialect, where the
rule is real: a replayed `thinking` block must carry the provider's
cryptographic signature, which a history part never carries — signatures are
attached only to the parts of the turn being streamed, and no history codec
reads `providerMetadata` — so only the pause-resume path has them (issues #189,
#193, #194, ADR-0014). The same documented rule was extended to a wire where it
has no basis.

## The decision

**On the OpenAI dialect, an assistant turn's reasoning replays as
`reasoning_content` on that turn's assistant message — gated on the current
model being reasoning-capable.**

- The gate is `isReasoningModel(modelId)` — the same catalog-derived
  classification (`ADR-0006`) the `reasoning_effort` field uses. A
  non-reasoning model's request stays byte-identical to before.
- The shape matches what the pause-resume path already emits for this dialect
  (`resume.ts` `openAIMessage`): one `reasoning_content` string, segments
  joined in stream order. The wire dialect has no signature and no encrypted
  payload; nothing else is replayed.
- A reasoning-only assistant turn (think → tool call, no prose) keeps the
  assistant message it already had — `content: null` plus its tool calls — and
  now carries its `reasoning_content` too. Only the reasoning used to vanish
  from that turn; the turn itself was emitted. A turn whose _only_ tool call was
  unpaired still vanishes whole, as it did before this change.
- The Anthropic dialect is unchanged: history still carries no thinking block,
  for the signature reason above.

The reasoning reaches history the ordinary way: the stream parser emits
`reasoning` parts, the host stores them in the assistant message, and the next
request reads them back. No prompt instructions are injected and no
provider-specific request fields are added (`preserve_thinking` is Qwen's
non-standard opt-in whose default is already "on"; it is deliberately not
sent).

## Consequences

- Tool-calling continuations on DeepSeek V4.x, GLM-5.3, and Qwen 3.8 Max carry
  the reasoning history their APIs document, instead of relying on those APIs
  tolerating its absence.
- Requests for models without reasoning capability are unchanged, so no
  unexpected field reaches a model that never emits reasoning.
- History token counts rise by the size of retained reasoning for
  reasoning-model sessions — that is the documented cost of the preserved
  thinking these vendors enable by default.
- A vendor that rejected unknown assistant fields would surface it
  immediately; the field is the one these dialects read, and vendors that
  ignore it document ignoring it (DeepSeek, no-tools case).
- `tests/provider-codecs.test.ts` pins the codec shapes (replay, gate,
  Anthropic unchanged); `tests/provider-transport.test.ts` pins the field on
  the outgoing wire through the mock server.

## Addendum — the legacy CLI `/v1/generate` wire (2026-10-28; moved from `/alpha/generate` in issue #379)

The Go-plan transport is a second wire served by the same gateway, and it
carries the same requirement. Its assistant reasoning is a
`{ type: "reasoning", text }` **content part** — the shape the official
command-code client's `toWireMessages` emits — not a message-level
`reasoning_content` string; the gateway ignores the latter. Beam 1.0 answers
HTTP 400 for the turn when an earlier assistant message with a payload omits the
part. `messagesToCC` therefore replays reasoning parts under the same
`isReasoningModel` gate as the OpenAI codec. The Provider API's Anthropic
dialect is still unchanged.

The gateway requires the part on **every** earlier assistant message that has
a payload — tool-bearing turns included, verified live; the initial #334 table's
tool-only exemption was wrong — and an empty part is rejected as if absent. A
turn from a non-reasoning model has no reasoning to replay, so for any payload
turn with no replayable reasoning `messagesToCC` synthesizes
`(no reasoning recorded for this earlier turn)` (issue #334). That is the
cross-model continuation case: a session started on a non-reasoning model and
continued on a reasoning one. Dropping the turn would destroy its context; the
placeholder is honest about the gap. Only turns that vanish whole — a
reasoning-only turn or one whose only tool call is unpaired — are exempt, and a
non-reasoning model's request stays byte-identical.

## Addendum — the cross-model placeholder on the OpenAI dialect (2026-11-03)

The OpenAI codec has the same gap (issue #334): a turn from a non-reasoning
model has no reasoning to replay, and Beam (and the other reasoning models)
reject history that omits it — tool-bearing turns included.
`promptToOpenAIMessages` therefore synthesizes the same
`(no reasoning recorded for this earlier turn)` placeholder for every
payload-bearing assistant turn with no replayable reasoning, gated on
`isReasoningModel` exactly like replay. An empty reasoning part counts as
absent.

The upstream contract is verified: Beam's chat template requires
`reasoning_content` when `allow_missing_thinking` is off, and an
OpenAI-compatible probe through OpenRouter rejects text-only and tool-bearing
history alike (HTTP 400) and accepts the placeholder (HTTP 200). Command Code's
Provider API behavior was not live-verified here: this repo's test account is
Go-plan, which has no Provider API access (HTTP 403). The change is defensive
and schema-valid if the gateway already tolerates missing reasoning.
