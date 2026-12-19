import type OpenAI from 'openai';
import type { ChatCompletionCreateParamsStreaming } from 'openai/resources/chat/completions';
import type {
  FinishReason,
  LlmEvent,
  Message,
  ModelCapabilities,
  ModelInfo,
  PromptRequest,
  Tool,
} from '../../types.js';
import { assertValidRequest } from '../../validate.js';

/**
 * OpenAI wire translation, shared between the native OpenAI adapter and the
 * Vertex-OpenAI adapter (which talks to third-party models hosted on Vertex AI
 * via the OpenAI-compatible endpoint).
 */
export async function* streamFromOpenAI(
  client: OpenAI,
  req: PromptRequest,
  options: {
    knownModels: ReadonlyArray<ModelInfo>;
    /**
     * Whether to set `stream_options: { include_usage: true }` on the
     * request. Defaults to `true` for OpenAI's native API. Set to `false`
     * for third-party OpenAI-compatible endpoints (e.g. Vertex AI's OpenAI
     * endpoint for partner models) that reject unknown extensions with a
     * 400 error. When disabled, the `end` event's `usage` field is omitted.
     */
    includeStreamOptions?: boolean;
    /**
     * If the caller did not supply `maxTokens`, use this value. Set by the
     * Vertex-OpenAI adapter because Vertex AI's Llama MaaS endpoint returns
     * an empty assistant message (zero tokens, `finish_reason: stop`) when
     * `max_tokens` is omitted. Leave undefined for OpenAI's native API,
     * which defaults correctly on its own.
     */
    defaultMaxTokens?: number;
    /**
     * Which wire parameter to use for the max-output cap. Defaults to a
     * per-request heuristic on `req.model` (see {@link needsMaxCompletionTokens}):
     * OpenAI's o-series reasoning models and gpt-5 family require
     * `max_completion_tokens`; everything else uses legacy `max_tokens`.
     *
     * Override when:
     *   - The model id doesn't reflect the underlying model (Azure OpenAI
     *     deployment names are arbitrary) — pass `'max_completion_tokens'`.
     *   - Talking to an older OpenAI-compat endpoint that only knows
     *     `max_tokens` (Vertex Llama MaaS, some local servers) — pass
     *     `'max_tokens'` to pin the legacy name.
     */
    tokensParam?: 'max_tokens' | 'max_completion_tokens';
    /**
     * Whether to forward `req.cacheKey` as the `prompt_cache_key` request
     * param. Defaults to `true` (OpenAI/Azure/Vertex-OpenAI/Baseten all
     * accept it). Set to `false` for Groq, which caches automatically
     * server-side and does not document this param (per Groq's strict
     * OpenAI-compat param handling).
     */
    includeCacheKey?: boolean;
    /**
     * The endpoint is OpenRouter. With `req.cacheKey` set and an Anthropic
     * model (`anthropic/...`), adds OpenRouter's top-level
     * `cache_control: {type: 'ephemeral'}` ("automatic" prompt caching: it
     * places the breakpoint on the last cacheable block and moves it forward
     * as the conversation grows). Anthropic models ignore `prompt_cache_key`,
     * so without this nothing is cached. Gated on OpenRouter because a strict
     * OpenAI-compatible backend rejects the whole request on an unknown field.
     */
    openRouterAutoCache?: boolean;
    /**
     * Optional adapter-supplied extractor that pulls vendor-specific
     * diagnostic data off the upstream HTTP response headers (request
     * id, rate-limit remaining, routing info, etc.) and returns it as
     * a flat key/value record.
     *
     * Called once per stream after the underlying `Response` is
     * available (via the OpenAI SDK's `.withResponse()` pattern). The
     * returned record is attached to the `end` event as
     * `vendorMetadata` if non-empty. Each adapter declares its own
     * allowlist — see the `huggingface`, `azure-openai`, `groq` etc.
     * adapters for examples.
     */
    vendorMetadataExtractor?: (
      headers: Headers,
    ) => Record<string, string | number>;
  },
): AsyncIterable<LlmEvent> {
  assertValidRequest(req);

  if (req.signal?.aborted) {
    yield { type: 'end', finishReason: 'aborted' };
    return;
  }

  const capabilities = capabilitiesFor(req.model, options.knownModels);
  const useTools = req.tools && req.tools.length > 0 && capabilities.tools;

  const messages = buildWireMessages(req);
  const tools = useTools ? formatTools(req.tools!) : undefined;

  const body: ChatCompletionCreateParamsStreaming = {
    model: req.model,
    messages: messages as ChatCompletionCreateParamsStreaming['messages'],
    stream: true,
    ...(options.includeStreamOptions !== false
      ? { stream_options: { include_usage: true } }
      : {}),
  };
  if (tools) {
    body.tools = tools as unknown as ChatCompletionCreateParamsStreaming['tools'];
    body.tool_choice = 'auto';
  }
  if (req.temperature !== undefined) body.temperature = req.temperature;
  if (req.cacheKey && options.includeCacheKey !== false) {
    (body as unknown as Record<string, unknown>).prompt_cache_key = req.cacheKey;
  }
  if (req.cacheKey && options.openRouterAutoCache && /^~?anthropic\//.test(req.model)) {
    (body as unknown as Record<string, unknown>).cache_control = { type: 'ephemeral' };
  }
  const effectiveMaxTokens = req.maxTokens ?? options.defaultMaxTokens;
  if (effectiveMaxTokens !== undefined) {
    const param =
      options.tokensParam ??
      (needsMaxCompletionTokens(req.model) ? 'max_completion_tokens' : 'max_tokens');
    (body as unknown as Record<string, unknown>)[param] = effectiveMaxTokens;
  }

  // Merge caller-supplied provider-specific params (e.g. Kimi's
  // chat_template_kwargs). Add-only: never overwrite a library-managed field,
  // so this can extend the request but not corrupt its core shape.
  if (req.providerParams) {
    const bodyRecord = body as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(req.providerParams)) {
      if (!(key in bodyRecord)) bodyRecord[key] = value;
    }
  }
  const bodyFields = body as unknown as Record<string, unknown>;
  // Without this, these models 400 when function tools are sent on chat completions.
  if (tools && bodyFields.reasoning_effort === undefined && needsEffortNoneForTools(req.model)) {
    bodyFields.reasoning_effort = 'none';
  }
  if (body.temperature !== undefined && rejectsTemperature(req.model, bodyFields.reasoning_effort)) {
    delete body.temperature;
  }

  // hrtime markers for client-side timing breakdown attached to the end event:
  //   t0 = before SDK call
  //   t1 = response headers received (after withResponse resolves)
  //   t2 = first content token yielded back to caller
  // `clientTiming` is omitted when t1 was never reached (error before headers).
  const t0 = process.hrtime.bigint();
  let t1: bigint | undefined;
  let t2: bigint | undefined;

  let stream;
  let responseHeaders: Headers | undefined;
  try {
    // Production: `.withResponse()` on the OpenAI SDK's APIPromise surfaces
    // the underlying HTTP `Response` so adapters that supply a
    // `vendorMetadataExtractor` can read response headers. Test mocks
    // typically return the stream directly (no APIPromise wrapper); fall
    // through to a plain await when `.withResponse` isn't present, so
    // existing test infrastructure keeps working unchanged.
    const apiPromise = client.chat.completions.create(body, { signal: req.signal });
    const maybeWithResponse = (apiPromise as unknown as {
      withResponse?: () => Promise<{
        data: Awaited<typeof apiPromise>;
        response: { headers?: Headers };
      }>;
    }).withResponse;
    if (typeof maybeWithResponse === 'function') {
      const result = await maybeWithResponse.call(apiPromise);
      stream = result.data;
      responseHeaders = result.response?.headers;
    } else {
      stream = await apiPromise;
    }
    t1 = process.hrtime.bigint();
  } catch (err) {
    if (isAbortError(err)) {
      yield { type: 'end', finishReason: 'aborted' };
      return;
    }
    throw err;
  }

  const pending: Record<number, PendingToolCall> = {};
  const startedIds = new Set<string>();
  const toolCallsEmitted = new Set<string>();
  let usage: { inputTokens?: number; outputTokens?: number; totalTokens?: number } | undefined;
  let finalFinishReason: FinishReason | null = null;
  let finalRawReason: string | undefined;
  let sawContent = false;

  try {
    for await (const chunk of stream) {
      if (req.signal?.aborted) {
        yield { type: 'end', finishReason: 'aborted' };
        return;
      }

      // Some OpenAI-compatible backends report failures as a single SSE event
      // carrying a top-level `error` (instead of a non-2xx status the SDK would
      // throw on). Surface it rather than silently ending with no output.
      const chunkError = (chunk as { error?: unknown }).error;
      if (chunkError) {
        const message =
          chunkError && typeof chunkError === 'object' && 'message' in chunkError
            ? String((chunkError as { message?: unknown }).message)
            : JSON.stringify(chunkError);
        throw new Error(`OpenAI-compatible stream returned an error: ${message}`);
      }

      if (chunk.usage) {
        // OpenAI's prompt_tokens INCLUDES cached tokens (cached_tokens is a
        // sub-detail). Subtract it out so inputTokens means UNCACHED input,
        // per the library's additive Usage convention. OpenRouter also reports
        // cache_write_tokens (Anthropic-family models), likewise included in
        // prompt_tokens, so it is subtracted too and surfaced separately.
        const details = chunk.usage.prompt_tokens_details as
          | { cached_tokens?: number; cache_write_tokens?: number }
          | undefined;
        const cachedTokens = details?.cached_tokens;
        const cacheWriteTokens = details?.cache_write_tokens;
        usage = {
          ...(chunk.usage.prompt_tokens !== undefined
            ? {
                inputTokens: Math.max(
                  0,
                  chunk.usage.prompt_tokens - (cachedTokens ?? 0) - (cacheWriteTokens ?? 0),
                ),
              }
            : {}),
          ...(chunk.usage.completion_tokens !== undefined
            ? { outputTokens: chunk.usage.completion_tokens }
            : {}),
          ...(chunk.usage.total_tokens !== undefined
            ? { totalTokens: chunk.usage.total_tokens }
            : {}),
          ...(cachedTokens !== undefined ? { cacheReadTokens: cachedTokens } : {}),
          ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
        };
      }

      const choice = chunk.choices?.[0];
      if (!choice) continue;

      const delta = choice.delta;
      const finishReason = choice.finish_reason;

      if (delta?.content) {
        if (t2 === undefined) t2 = process.hrtime.bigint();
        sawContent = true;
        yield { type: 'token', text: delta.content };
      }

      if (delta?.tool_calls) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index;
          if (!pending[idx]) {
            pending[idx] = { id: '', name: '', arguments: '' };
          }
          if (tc.id) pending[idx].id += tc.id;
          if (tc.function?.name) pending[idx].name += tc.function.name;
          if (tc.function?.arguments) pending[idx].arguments += tc.function.arguments;

          if (pending[idx].id && pending[idx].name && !startedIds.has(pending[idx].id)) {
            startedIds.add(pending[idx].id);
            yield {
              type: 'toolCallStart',
              id: pending[idx].id,
              name: pending[idx].name,
            };
          }
        }
      }

      if (finishReason === 'tool_calls') {
        if (req.signal?.aborted) {
          yield { type: 'end', finishReason: 'aborted' };
          return;
        }
        for (const tc of Object.values(pending)) {
          if (!tc.id || !tc.name) continue;
          if (toolCallsEmitted.has(tc.id)) continue;
          toolCallsEmitted.add(tc.id);
          let args: unknown = {};
          try {
            args = tc.arguments ? JSON.parse(tc.arguments) : {};
          } catch {
            args = {};
          }
          yield {
            type: 'toolCall',
            id: tc.id,
            name: tc.name,
            arguments: args,
          };
        }
        finalFinishReason = 'tool';
        finalRawReason = finishReason;
      } else if (finishReason) {
        finalFinishReason = mapFinishReason(finishReason);
        finalRawReason = finishReason;
      }
    }
  } catch (err) {
    if (isAbortError(err)) {
      yield { type: 'end', finishReason: 'aborted' };
      return;
    }
    throw err;
  }

  // A valid completion stream always emits at least a finish_reason. If we got
  // through the whole stream with no content, no tool calls, no usage, and no
  // finish reason, the response was not a real completion — typically a
  // misconfigured base URL or a vendor error returned inside an HTTP 200 body
  // (which the SDK does not treat as an error). Fail loudly instead of
  // returning a silent empty turn that a caller would forward to TTS.
  const producedNothing =
    finalFinishReason === null &&
    !sawContent &&
    toolCallsEmitted.size === 0 &&
    startedIds.size === 0 &&
    usage === undefined;
  if (producedNothing) {
    throw new Error(
      'OpenAI-compatible stream produced no data (no content, tool calls, usage, or finish ' +
        'reason). This usually means a misconfigured base URL or a vendor error returned in an ' +
        'HTTP 200 body. Verify the base URL and credentials.',
    );
  }

  const endEvent: Extract<LlmEvent, { type: 'end' }> = {
    type: 'end',
    finishReason: finalFinishReason ?? 'stop',
    ...(usage ? { usage } : {}),
    ...(finalRawReason ? { rawReason: finalRawReason } : {}),
  };

  if (options.vendorMetadataExtractor && responseHeaders) {
    const metadata = options.vendorMetadataExtractor(responseHeaders);
    if (metadata && Object.keys(metadata).length > 0) {
      endEvent.vendorMetadata = metadata;
    }
  }

  if (t1 !== undefined) {
    const t3 = process.hrtime.bigint();
    endEvent.clientTiming = {
      requestToHeadersMs: Number(t1 - t0) / 1e6,
      ...(t2 !== undefined
        ? { headersToFirstTokenMs: Number(t2 - t1) / 1e6 }
        : {}),
      totalMs: Number(t3 - t0) / 1e6,
    };
  }

  yield endEvent;
}

export function appendOpenAIAssistantToolCall(
  history: Message[],
  toolCalls: ReadonlyArray<Extract<LlmEvent, { type: 'toolCall' }>>,
  assistantText?: string,
): Message[] {
  const text = assistantText?.trim() ? assistantText : null;
  const wireMessage = {
    role: 'assistant',
    content: text,
    tool_calls: toolCalls.map((tc) => ({
      id: tc.id,
      type: 'function',
      function: {
        name: tc.name,
        arguments: typeof tc.arguments === 'string'
          ? tc.arguments
          : JSON.stringify(tc.arguments ?? {}),
      },
    })),
  };
  return [
    ...history,
    {
      role: 'assistant',
      content: text ?? '',
      vendorRaw: wireMessage,
    },
  ];
}

export function appendOpenAIToolResult(
  history: Message[],
  toolCallId: string,
  result: unknown,
): Message[] {
  const content = typeof result === 'string' ? result : JSON.stringify(result);
  const wireMessage = {
    role: 'tool',
    tool_call_id: toolCallId,
    content,
  };
  return [
    ...history,
    {
      role: 'tool',
      content,
      vendorRaw: wireMessage,
    },
  ];
}

/**
 * Call `models.list()` and normalise results, merging capabilities from a
 * known-models table when possible.
 */
export async function listOpenAICompatibleModels(
  client: OpenAI,
  knownModels: ReadonlyArray<ModelInfo>,
): Promise<ModelInfo[]> {
  const result = await client.models.list();
  const out: ModelInfo[] = [];
  for (const m of result.data) {
    const known = knownModels.find((k) => k.id === m.id);
    if (known) {
      out.push(known);
    } else {
      out.push({
        id: m.id,
        capabilities: defaultCapabilitiesForUnknown(m.id),
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Helpers (internal)
// ---------------------------------------------------------------------------

interface PendingToolCall {
  id: string;
  name: string;
  arguments: string;
}

function buildWireMessages(req: PromptRequest): unknown[] {
  const out: unknown[] = [];
  if (req.system) {
    out.push({ role: 'system', content: req.system });
  }
  for (const msg of req.messages) {
    if (msg.vendorRaw && typeof msg.vendorRaw === 'object') {
      out.push(msg.vendorRaw);
    } else {
      out.push({ role: msg.role, content: msg.content });
    }
  }
  return out;
}

function formatTools(tools: Tool[]): Array<Record<string, unknown>> {
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description ?? '',
      parameters: t.parameters ?? { type: 'object', properties: {} },
    },
  }));
}

export function capabilitiesFor(
  modelId: string,
  knownModels: ReadonlyArray<ModelInfo>,
): ModelCapabilities {
  const known = knownModels.find((k) => k.id === modelId);
  if (known) return known.capabilities;
  return defaultCapabilitiesForUnknown(modelId);
}

/**
 * Does this model id require `max_completion_tokens` instead of legacy
 * `max_tokens`? OpenAI's reasoning family (o1, o3, o4) and gpt-5 onward dropped
 * `max_tokens` and return a 400 `Unsupported parameter` when it's sent.
 * Older chat models (gpt-4, gpt-4o, gpt-3.5-turbo) still accept `max_tokens`,
 * so we only switch when the model id matches the newer prefixes.
 *
 * Exposed so adapter authors (and tests) can rely on the same heuristic.
 */
export function needsMaxCompletionTokens(modelId: string): boolean {
  return /^(o\d|gpt-[5-9])/i.test(modelId);
}

/**
 * OpenAI gpt-5+ reject `temperature` unless reasoning effort is `none`;
 * gpt-5.5 and later default to a higher effort, gpt-5.1 to 5.4 default to none.
 */
export function rejectsTemperature(modelId: string, effort: unknown): boolean {
  const id = modelId.replace(/^openai\//i, '');
  if (effort === 'none' || !/^gpt-[5-9]/i.test(id)) return false;
  if (effort !== undefined) return true;
  return /^gpt-(5\.([5-9]|\d{2,})|[6-9])/i.test(id);
}

/**
 * gpt-5.6+ and gpt-6 reject function tools on chat completions unless effort
 * is none; astra/pro and gpt-6.1+ sol reject none.
 */
export function needsEffortNoneForTools(modelId: string): boolean {
  const id = modelId.replace(/^openai\//i, '');
  return /^gpt-(5\.([6-9]|\d{2,})|[6-9])/i.test(id) && !/-(astra|pro)\b|gpt-(6\.[1-9]|[7-9])[\d.]*-sol\b/i.test(id);
}

export function defaultCapabilitiesForUnknown(modelId: string): ModelCapabilities {
  const isReasoning = /^o[13]([-/]|$)/i.test(modelId);
  if (isReasoning) {
    return {
      streaming: false,
      tools: false,
      vision: false,
      systemPrompt: false,
    };
  }
  return {
    streaming: true,
    tools: true,
    vision: false,
    systemPrompt: true,
  };
}

function mapFinishReason(r: string): FinishReason {
  switch (r) {
    case 'stop': return 'stop';
    case 'tool_calls': return 'tool';
    case 'function_call': return 'tool';
    case 'length': return 'length';
    case 'content_filter': return 'filtered';
    default: return 'stop';
  }
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: string; message?: string };
  return (
    e.name === 'APIUserAbortError' ||
    e.name === 'AbortError' ||
    e.code === 'ABORT_ERR' ||
    (typeof e.message === 'string' && /aborted/i.test(e.message))
  );
}
