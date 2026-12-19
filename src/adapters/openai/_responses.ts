import type OpenAI from 'openai';
import type { ResponseCreateParamsStreaming } from 'openai/resources/responses/responses';
import type {
  ContentBlock,
  FinishReason,
  LlmEvent,
  Message,
  ModelInfo,
  PromptRequest,
  Tool,
} from '../../types.js';
import { assertValidRequest } from '../../validate.js';
import { capabilitiesFor, isAbortError } from './_streaming.js';

/** Responses API rejects tiny caps (min 16); the chat path has no such floor. */
const MIN_OUTPUT_TOKENS = 16;

interface BufferedToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** Responses API path for gpt-6+; chat-shaped history is translated on send so fallback keeps working. */
export async function* streamFromOpenAIResponses(
  client: OpenAI,
  req: PromptRequest,
  options: {
    knownModels: ReadonlyArray<ModelInfo>;
    includeCacheKey?: boolean;
    vendorMetadataExtractor?: (headers: Headers) => Record<string, string | number>;
  },
): AsyncIterable<LlmEvent> {
  assertValidRequest(req);

  if (req.signal?.aborted) {
    yield { type: 'end', finishReason: 'aborted' };
    return;
  }

  const capabilities = capabilitiesFor(req.model, options.knownModels);
  const useTools = req.tools && req.tools.length > 0 && capabilities.tools;

  const body: Record<string, unknown> = {
    model: req.model,
    input: buildInput(req),
    stream: true,
    store: false,
  };
  if (req.system) body.instructions = req.system;
  if (useTools) {
    body.tools = req.tools!.map(formatTool);
    body.tool_choice = 'auto';
  }
  if (req.maxTokens !== undefined) {
    body.max_output_tokens = Math.max(MIN_OUTPUT_TOKENS, req.maxTokens);
  }
  if (req.cacheKey && options.includeCacheKey !== false) body.prompt_cache_key = req.cacheKey;
  if (req.providerParams) mergeProviderParams(body, req.providerParams);
  // Reasoning models reject temperature unless effort is none; drop it as the Anthropic adapter does.
  const effort = isRecord(body.reasoning) ? body.reasoning.effort : undefined;
  if (effort !== 'none') delete body.temperature;
  else if (req.temperature !== undefined) body.temperature = req.temperature;

  const t0 = process.hrtime.bigint();
  let t1: bigint | undefined;
  let t2: bigint | undefined;

  let stream: AsyncIterable<unknown>;
  let responseHeaders: Headers | undefined;
  try {
    const apiPromise = client.responses.create(
      body as unknown as ResponseCreateParamsStreaming,
      { signal: req.signal },
    );
    // Test mocks return the stream directly, without an APIPromise wrapper.
    const maybeWithResponse = (apiPromise as unknown as {
      withResponse?: () => Promise<{
        data: AsyncIterable<unknown>;
        response: { headers?: Headers };
      }>;
    }).withResponse;
    if (typeof maybeWithResponse === 'function') {
      const result = await maybeWithResponse.call(apiPromise);
      stream = result.data;
      responseHeaders = result.response?.headers;
    } else {
      stream = (await apiPromise) as unknown as AsyncIterable<unknown>;
    }
    t1 = process.hrtime.bigint();
  } catch (err) {
    if (isAbortError(err)) {
      yield { type: 'end', finishReason: 'aborted' };
      return;
    }
    throw err;
  }

  const startedIds = new Set<string>();
  const buffered: BufferedToolCall[] = [];
  let usage: Extract<LlmEvent, { type: 'end' }>['usage'];
  let finalFinishReason: FinishReason | null = null;
  let finalRawReason: string | undefined;
  let sawContent = false;

  try {
    for await (const raw of stream) {
      if (req.signal?.aborted) {
        yield { type: 'end', finishReason: 'aborted' };
        return;
      }
      const event = raw as ResponsesEvent;

      switch (event.type) {
        case 'error': {
          throw new Error(`OpenAI Responses stream returned an error: ${errorMessage(event)}`);
        }
        case 'response.output_text.delta': {
          if (event.delta) {
            if (t2 === undefined) t2 = process.hrtime.bigint();
            sawContent = true;
            yield { type: 'token', text: event.delta };
          }
          break;
        }
        case 'response.output_item.added': {
          const item = event.item;
          if (item?.type === 'function_call' && item.call_id && item.name && !startedIds.has(item.call_id)) {
            startedIds.add(item.call_id);
            yield { type: 'toolCallStart', id: item.call_id, name: item.name };
          }
          break;
        }
        case 'response.output_item.done': {
          const item = event.item;
          if (item?.type === 'function_call' && item.call_id && item.name) {
            if (!startedIds.has(item.call_id)) {
              startedIds.add(item.call_id);
              yield { type: 'toolCallStart', id: item.call_id, name: item.name };
            }
            buffered.push({ id: item.call_id, name: item.name, arguments: item.arguments ?? '' });
          }
          break;
        }
        case 'response.failed': {
          throw new Error(
            `OpenAI Responses stream returned an error: ${errorMessage(event.response)}`,
          );
        }
        case 'response.completed':
        case 'response.incomplete': {
          usage = mapUsage(event.response?.usage);
          if (event.type === 'response.completed') {
            // Tool calls are emitted only on a complete response; a truncated one has partial args.
            for (const tc of buffered) {
              yield { type: 'toolCall', id: tc.id, name: tc.name, arguments: parseArgs(tc.arguments) };
            }
            finalFinishReason = buffered.length > 0 ? 'tool' : 'stop';
            finalRawReason = event.response?.status ?? 'completed';
          } else {
            const reason = event.response?.incomplete_details?.reason;
            finalFinishReason = mapIncompleteReason(reason);
            finalRawReason = reason ?? 'incomplete';
          }
          break;
        }
        default:
          break;
      }
    }
  } catch (err) {
    if (isAbortError(err)) {
      yield { type: 'end', finishReason: 'aborted' };
      return;
    }
    throw err;
  }

  // The SDK ends the stream quietly on abort; don't report that as an empty response.
  if (req.signal?.aborted) {
    yield { type: 'end', finishReason: 'aborted' };
    return;
  }

  // Responses always ends with completed/incomplete/failed; without one the stream was cut off.
  if (finalFinishReason === null) {
    const what = !sawContent && startedIds.size === 0 && usage === undefined
      ? 'produced no data (check the base URL and credentials)'
      : 'ended without a terminal event (connection cut mid-response)';
    throw new Error(`OpenAI Responses stream ${what}.`);
  }

  const endEvent: Extract<LlmEvent, { type: 'end' }> = {
    type: 'end',
    finishReason: finalFinishReason,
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
      ...(t2 !== undefined ? { headersToFirstTokenMs: Number(t2 - t1) / 1e6 } : {}),
      totalMs: Number(t3 - t0) / 1e6,
    };
  }

  yield endEvent;
}

// ---------------------------------------------------------------------------
// Helpers (internal)
// ---------------------------------------------------------------------------

interface ResponsesEvent {
  type: string;
  delta?: string;
  message?: string;
  error?: unknown;
  item?: { type?: string; call_id?: string; name?: string; arguments?: string };
  response?: {
    status?: string;
    error?: { message?: string } | null;
    incomplete_details?: { reason?: string } | null;
    usage?: ResponsesUsage;
  };
}

interface ResponsesUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
}

function errorMessage(src: ResponsesEvent | ResponsesEvent['response']): string {
  if (!src) return 'unknown error';
  if ('message' in src && typeof src.message === 'string') return src.message;
  const err = src.error;
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message?: unknown }).message);
  }
  return err ? JSON.stringify(err) : 'unknown error';
}

function mapUsage(u: ResponsesUsage | undefined): Extract<LlmEvent, { type: 'end' }>['usage'] {
  if (!u) return undefined;
  // input_tokens INCLUDES cached/cache-write tokens; subtract so inputTokens is UNCACHED.
  const cached = u.input_tokens_details?.cached_tokens;
  const cacheWrite = u.input_tokens_details?.cache_write_tokens;
  return {
    ...(u.input_tokens !== undefined
      ? { inputTokens: Math.max(0, u.input_tokens - (cached ?? 0) - (cacheWrite ?? 0)) }
      : {}),
    ...(u.output_tokens !== undefined ? { outputTokens: u.output_tokens } : {}),
    ...(u.total_tokens !== undefined ? { totalTokens: u.total_tokens } : {}),
    ...(cached !== undefined ? { cacheReadTokens: cached } : {}),
    ...(cacheWrite !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
  };
}

function mapIncompleteReason(reason: string | undefined): FinishReason {
  switch (reason) {
    case 'max_output_tokens': return 'length';
    case 'content_filter': return 'filtered';
    default: return 'stop';
  }
}

function parseArgs(args: string): unknown {
  try {
    return args ? JSON.parse(args) : {};
  } catch {
    return {};
  }
}

function formatTool(t: Tool): Record<string, unknown> {
  return {
    type: 'function',
    name: t.name,
    description: t.description ?? '',
    parameters: t.parameters ?? { type: 'object', properties: {} },
    strict: false,
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Add-only merge, except chat-style keys that have a Responses equivalent. */
function mergeProviderParams(body: Record<string, unknown>, params: Record<string, unknown>): void {
  const { reasoning_effort, verbosity, response_format, reasoning, text, ...rest } = params;

  if (reasoning_effort !== undefined || isRecord(reasoning)) {
    body.reasoning = {
      ...(reasoning_effort !== undefined ? { effort: reasoning_effort } : {}),
      ...(isRecord(reasoning) ? reasoning : {}),
    };
  } else if (reasoning !== undefined) {
    rest.reasoning = reasoning;
  }

  // Chat's nested json_schema shape is flattened into Responses' text.format.
  const format =
    isRecord(response_format) && response_format.type === 'json_schema' && isRecord(response_format.json_schema)
      ? { type: 'json_schema', ...response_format.json_schema }
      : response_format;
  if (verbosity !== undefined || format !== undefined || isRecord(text)) {
    body.text = {
      ...(verbosity !== undefined ? { verbosity } : {}),
      ...(format !== undefined ? { format } : {}),
      ...(isRecord(text) ? text : {}),
    };
  } else if (text !== undefined) {
    rest.text = text;
  }

  for (const [key, value] of Object.entries(rest)) {
    if (!CHAT_MANAGED_KEYS.has(key) && !(key in body)) body[key] = value;
  }
}

// Library-managed on chat; the Responses API rejects them, so a chat-era vendorParams must not leak them.
const CHAT_MANAGED_KEYS = new Set(['messages', 'max_tokens', 'max_completion_tokens', 'stream_options']);

function buildInput(req: PromptRequest): unknown[] {
  const out: unknown[] = [];
  for (const msg of req.messages) {
    if (msg.vendorRaw && isRecord(msg.vendorRaw)) {
      translateVendorRaw(msg.vendorRaw, out);
    } else {
      translateMessage(msg, out);
    }
  }
  return out;
}

function stringify(v: unknown): string {
  return typeof v === 'string' ? v : JSON.stringify(v ?? '');
}

function translateVendorRaw(raw: Record<string, unknown>, out: unknown[]): void {
  if (raw.role === 'assistant' && Array.isArray(raw.tool_calls)) {
    if (typeof raw.content === 'string' && raw.content) {
      out.push({ role: 'assistant', content: raw.content });
    }
    for (const tc of raw.tool_calls as Array<Record<string, unknown>>) {
      const fn = (tc.function ?? {}) as Record<string, unknown>;
      out.push({
        type: 'function_call',
        call_id: tc.id,
        name: fn.name,
        arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
      });
    }
    return;
  }
  if (raw.role === 'tool') {
    out.push({
      type: 'function_call_output',
      call_id: raw.tool_call_id,
      output: stringify(raw.content),
    });
    return;
  }
  out.push(raw);
}

function translateMessage(msg: Message, out: unknown[]): void {
  if (typeof msg.content === 'string') {
    out.push({ role: msg.role, content: msg.content });
    return;
  }
  const textType = msg.role === 'assistant' ? 'output_text' : 'input_text';
  let parts: unknown[] = [];
  const flush = () => {
    if (parts.length > 0) out.push({ role: msg.role, content: parts });
    parts = [];
  };
  for (const block of msg.content as ContentBlock[]) {
    if (block.type === 'text') {
      parts.push({ type: textType, text: block.text });
    } else if (block.type === 'image') {
      const { kind, data, mimeType } = block.source;
      parts.push({
        type: 'input_image',
        image_url: kind === 'url' ? data : `data:${mimeType ?? 'image/png'};base64,${data}`,
      });
    } else if (block.type === 'toolResult') {
      flush();
      out.push({
        type: 'function_call_output',
        call_id: block.toolCallId,
        output: stringify(block.content),
      });
    }
  }
  flush();
}
