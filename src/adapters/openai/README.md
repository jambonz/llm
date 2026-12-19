# openai

Adapter for OpenAI's native chat-completions API, plus any OpenAI-compatible endpoint (DeepSeek — see [`factory.ts`](./factory.ts) for the DeepSeek alias, LM Studio, Ollama, vLLM, self-hosted gateways).

This is the **reference adapter**. The streaming helpers in [`_streaming.ts`](./_streaming.ts) are shared with [`vertex-openai`](../vertex-openai/). When in doubt about wire shape or event flow, this is the one to read first.

## Mental model

OpenAI's Chat Completions API is the *de facto* standard for LLM wire protocols — enough vendors clone it that we can reuse the same SDK (`openai` npm package) across multiple adapters with only auth + `baseURL` differing. This adapter is essentially:

- `new OpenAI({apiKey, baseURL?})` for the client
- `streamFromOpenAI(client, req)` for wire translation

Anything non-OpenAI specific lives in `_streaming.ts`.

## Auth

`apiKey` only. Optional `baseURL` lets operators point at compatible endpoints (DeepSeek's `https://api.deepseek.com/v1`, a local Ollama on `http://localhost:11434/v1`, etc.).

## Quirks worth knowing

### Tool-call arguments arrive fragmented

OpenAI streams `tool_calls[].function.arguments` as multiple delta chunks (not whole JSON strings). The shared streaming helper accumulates by `index` and emits one `toolCall` event per tool once `finish_reason: 'tool_calls'` arrives.

### Reasoning models (o1, o3) have different capabilities

`streaming: false`, `tools: false`, `systemPrompt: false`. The manifest's `knownModels` table flags these; the `defaultCapabilitiesForUnknown()` helper applies the same rule via regex (`^o[13]([-/]|$)`) so a user-provided `o3-preview-…` id maps to the right defaults without a manifest release.

### No `stream_options.include_usage` for third-party endpoints

OpenAI's native API honors `stream_options: { include_usage: true }` to send a final usage chunk; many compatible endpoints 400 on unknown options. The shared helper has `includeStreamOptions` controlled by the caller — native OpenAI leaves it on (default), vertex-openai sets it off.

### SDK 6.x drops gzipped 4xx bodies

Error bodies that arrive with `Content-Encoding: gzip` are silently dropped by the OpenAI SDK, leaving `error.message = "NNN status code (no body)"`. This bit us hard on Vertex-OpenAI (see that adapter's README). Native OpenAI rarely gzip-compresses errors so we don't intercept here, but if a compatible backend starts doing it, copy vertex-openai's `surfaceErrorBody` pattern.

### Responses API for gpt-6+

Chat Completions rejects function tools on gpt-6.x with reasoning enabled (6.1 accepts them only with `reasoning_effort: none`, 6.2 rejects `none` too), while `/v1/responses` works for both. So `stream()` routes to [`_responses.ts`](./_responses.ts) when `vendor === 'openai'`, the `baseURL` is unset or an `api.openai.com` host (regional ones such as `eu.api.openai.com` included), and the model matches `^(ft:)?gpt-[6-9]`. Chat-only library-managed keys in `providerParams` (`max_tokens`, `max_completion_tokens`, `messages`, `stream_options`) are dropped on this path. Everything else (gpt-4o, gpt-5.x, proxies, deepseek/xai/etc.) stays on Chat Completions, unchanged.

- History stays chat-shaped (`vendorRaw` tool calls/results) so fallback to other vendors keeps working; it is translated to Responses `input` items at wire time.
- Sent with `store: false`; reasoning items are not replayed, so reasoning does not carry across tool turns.
- `max_output_tokens` is floored at 16 (the API's minimum).
- `providerParams`: `reasoning_effort` → `reasoning.effort`, `verbosity` → `text.verbosity`, `response_format` → `text.format`; other keys are add-only. Chat-only keys (`stop`, `logprobs`, `presence_penalty`, …) are rejected by the vendor.
- Default reasoning effort on Responses is `medium`; voice agents should set `vendorParams: { reasoning_effort: 'low' }`.

## `testCredential()`

Calls `client.models.list()` — cheapest authenticated GET, no token cost, works against any OpenAI-compatible backend that honors `/v1/models`.

## Shared code path

[`_streaming.ts`](./_streaming.ts) is imported by [`../vertex-openai/adapter.ts`](../vertex-openai/adapter.ts). Changes here affect both. If a change is OpenAI-specific (not applicable to Vertex's OpenAI-compat endpoint), do it in the adapter, not the helper.

## Models

See [`manifest.ts`](./manifest.ts). Update `knownModels` when OpenAI ships or deprecates a model. `knownModels[0]` is the probe-model default for any operator tooling that needs one — keep a widely-accessible model there (currently `gpt-6-luna`). Mark retired models `deprecated: true` rather than deleting them: the portal hides those from its pickers.
