import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  responsesCreate: vi.fn(),
  modelsList: vi.fn(),
}));

vi.mock('openai', () => {
  class MockOpenAI {
    chat = { completions: { create: mocks.create } };
    responses = { create: mocks.responsesCreate };
    models = { list: mocks.modelsList };
    constructor(_opts: unknown) {
      // no-op
    }
  }
  return { default: MockOpenAI };
});

import { createLlm } from '../../../src/index.js';
import { _resetRegistryForTests, registerAdapter } from '../../../src/registry.js';
import {
  deepseekFactory,
  openAIFactory,
  xaiFactory,
} from '../../../src/adapters/openai/index.js';
import type { LlmAdapter, LlmEvent, PromptRequest } from '../../../src/types.js';

type Ev = Record<string, unknown>;

function mockStream(events: Ev[]): AsyncIterable<Ev> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const e of events) yield e;
    },
  };
}

function usage(extra: Ev = {}): Ev {
  return {
    input_tokens: 100,
    input_tokens_details: { cached_tokens: 30, cache_write_tokens: 10 },
    output_tokens: 20,
    total_tokens: 120,
    ...extra,
  };
}

const completed = (u: Ev = usage()): Ev => ({
  type: 'response.completed',
  response: { status: 'completed', incomplete_details: null, usage: u },
});

function fnCall(id: string, name: string, args: string, type: string): Ev {
  return {
    type,
    item: {
      type: 'function_call',
      id: `fc_${id}`,
      call_id: `call_${id}`,
      name,
      arguments: args,
      status: type.endsWith('added') ? 'in_progress' : 'completed',
    },
  };
}

async function drain(adapter: LlmAdapter, req: PromptRequest): Promise<LlmEvent[]> {
  const events: LlmEvent[] = [];
  for await (const e of adapter.stream(req)) events.push(e);
  return events;
}

async function buildAdapter(
  vendor: 'openai' | 'xai' | 'deepseek' = 'openai',
  baseURL?: string,
): Promise<LlmAdapter> {
  return createLlm({
    vendor,
    auth: { kind: 'apiKey', apiKey: 'sk-test', ...(baseURL ? { baseURL } : {}) },
  });
}

const chatStop = () =>
  mockStream([{ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }]);

function programResponses(events: Ev[]): void {
  mocks.responsesCreate.mockResolvedValue(mockStream(events));
}

function lastBody(): Record<string, any> {
  return mocks.responsesCreate.mock.calls[0]![0];
}

const userReq = (model = 'gpt-6.1-terra', extra: Partial<PromptRequest> = {}): PromptRequest => ({
  model,
  messages: [{ role: 'user', content: 'hi' }],
  ...extra,
});

describe('OpenAI adapter — Responses API (gpt-6+)', () => {
  beforeEach(() => {
    _resetRegistryForTests();
    registerAdapter(openAIFactory);
    registerAdapter(xaiFactory);
    registerAdapter(deepseekFactory);
    mocks.create.mockReset();
    mocks.responsesCreate.mockReset();
    mocks.modelsList.mockReset();
    mocks.create.mockImplementation(async () => chatStop());
    programResponses([completed()]);
  });

  afterEach(() => {
    _resetRegistryForTests();
  });

  describe('routing', () => {
    it('routes gpt-6.1-terra to responses.create', async () => {
      await drain(await buildAdapter(), userReq('gpt-6.1-terra'));
      expect(mocks.responsesCreate).toHaveBeenCalledTimes(1);
      expect(mocks.create).not.toHaveBeenCalled();
    });

    it('routes api.openai.com baseURL with gpt-6 to responses.create', async () => {
      await drain(await buildAdapter('openai', 'https://api.openai.com/v1'), userReq('gpt-6.2-sol'));
      expect(mocks.responsesCreate).toHaveBeenCalledTimes(1);
    });

    it('routes a regional api.openai.com host to responses.create', async () => {
      await drain(await buildAdapter('openai', 'https://eu.api.openai.com/v1'), userReq('gpt-6.1-terra'));
      expect(mocks.responsesCreate).toHaveBeenCalledTimes(1);
    });

    it('routes a fine-tuned gpt-6 id to responses.create', async () => {
      await drain(await buildAdapter(), userReq('ft:gpt-6.1-terra:org::abc123'));
      expect(mocks.responsesCreate).toHaveBeenCalledTimes(1);
    });

    it('keeps a lookalike host on chat', async () => {
      await drain(await buildAdapter('openai', 'https://notapi.openai.com.evil/v1'), userReq('gpt-6.1'));
      expect(mocks.create).toHaveBeenCalledTimes(1);
      expect(mocks.responsesCreate).not.toHaveBeenCalled();
    });

    it.each(['gpt-4o', 'gpt-5.5'])('keeps %s on chat.completions', async (model) => {
      await drain(await buildAdapter(), userReq(model));
      expect(mocks.create).toHaveBeenCalledTimes(1);
      expect(mocks.responsesCreate).not.toHaveBeenCalled();
    });

    it('keeps gpt-6.1 on chat when baseURL is a proxy', async () => {
      await drain(await buildAdapter('openai', 'https://proxy.example/v1'), userReq('gpt-6.1'));
      expect(mocks.create).toHaveBeenCalledTimes(1);
      expect(mocks.responsesCreate).not.toHaveBeenCalled();
    });

    it.each(['xai', 'deepseek'] as const)('keeps %s with a gpt-6 id on chat', async (vendor) => {
      await drain(await buildAdapter(vendor), userReq('gpt-6.1'));
      expect(mocks.create).toHaveBeenCalledTimes(1);
      expect(mocks.responsesCreate).not.toHaveBeenCalled();
    });
  });

  describe('request body', () => {
    it('maps system, tools, store, cache key and max_output_tokens', async () => {
      await drain(
        await buildAdapter(),
        userReq('gpt-6.1-terra', {
          system: 'Be brief.',
          cacheKey: 'call-1',
          maxTokens: 256,
          tools: [
            {
              name: 'lookup',
              description: 'Look up a thing',
              parameters: { type: 'object', properties: { q: { type: 'string' } } },
            },
          ],
        }),
      );
      const body = lastBody();
      expect(body.model).toBe('gpt-6.1-terra');
      expect(body.instructions).toBe('Be brief.');
      expect(body.stream).toBe(true);
      expect(body.store).toBe(false);
      expect(body.prompt_cache_key).toBe('call-1');
      expect(body.max_output_tokens).toBe(256);
      expect(body.tool_choice).toBe('auto');
      expect(body.tools).toEqual([
        {
          type: 'function',
          name: 'lookup',
          description: 'Look up a thing',
          parameters: { type: 'object', properties: { q: { type: 'string' } } },
          strict: false,
        },
      ]);
      expect(body.messages).toBeUndefined();
      expect(body.input).toEqual([{ role: 'user', content: 'hi' }]);
    });

    it('omits instructions, tools and tool_choice when absent', async () => {
      await drain(await buildAdapter(), userReq());
      const body = lastBody();
      expect('instructions' in body).toBe(false);
      expect('tools' in body).toBe(false);
      expect('tool_choice' in body).toBe(false);
      expect('max_output_tokens' in body).toBe(false);
    });

    it('floors max_output_tokens at 16', async () => {
      await drain(await buildAdapter(), userReq('gpt-6.1-terra', { maxTokens: 5 }));
      expect(lastBody().max_output_tokens).toBe(16);
    });

    it('drops temperature, which gpt-6 rejects at its default reasoning effort', async () => {
      await drain(await buildAdapter(), userReq('gpt-6.1-terra', { temperature: 0.3 }));
      expect('temperature' in lastBody()).toBe(false);
    });

    it('drops a providerParams temperature unless reasoning effort is none', async () => {
      await drain(await buildAdapter(), userReq('gpt-6.1-terra', { providerParams: { temperature: 0.3 } }));
      expect('temperature' in lastBody()).toBe(false);
    });

    it('passes temperature through when reasoning effort is none', async () => {
      await drain(
        await buildAdapter(),
        userReq('gpt-6.1-terra', { temperature: 0.3, providerParams: { reasoning_effort: 'none' } }),
      );
      expect(lastBody().temperature).toBe(0.3);
    });

    it('maps providerParams to Responses keys', async () => {
      await drain(
        await buildAdapter(),
        userReq('gpt-6.1-terra', {
          providerParams: {
            reasoning_effort: 'low',
            verbosity: 'low',
            response_format: {
              type: 'json_schema',
              json_schema: { name: 'out', schema: { type: 'object' }, strict: true },
            },
            service_tier: 'priority',
            model: 'should-not-override',
          },
        }),
      );
      const body = lastBody();
      expect(body.reasoning).toEqual({ effort: 'low' });
      expect(body.text).toEqual({
        verbosity: 'low',
        format: { type: 'json_schema', name: 'out', schema: { type: 'object' }, strict: true },
      });
      expect(body.service_tier).toBe('priority');
      expect(body.model).toBe('gpt-6.1-terra');
      expect('reasoning_effort' in body).toBe(false);
      expect('verbosity' in body).toBe(false);
      expect('response_format' in body).toBe(false);
    });

    it('drops chat-only library-managed keys from providerParams', async () => {
      await drain(
        await buildAdapter(),
        userReq('gpt-6.1-terra', {
          maxTokens: 200,
          providerParams: {
            max_completion_tokens: 50,
            max_tokens: 50,
            messages: [],
            stream_options: { include_usage: true },
            seed: 7,
          },
        }),
      );
      const body = lastBody();
      expect(body.max_output_tokens).toBe(200);
      for (const k of ['max_completion_tokens', 'max_tokens', 'messages', 'stream_options']) {
        expect(k in body).toBe(false);
      }
      expect(body.seed).toBe(7);
    });

    it('merges reasoning_effort with a caller reasoning object and text object', async () => {
      await drain(
        await buildAdapter(),
        userReq('gpt-6.1-terra', {
          providerParams: {
            reasoning_effort: 'low',
            reasoning: { summary: 'auto' },
            verbosity: 'high',
            text: { format: { type: 'text' } },
          },
        }),
      );
      const body = lastBody();
      expect(body.reasoning).toEqual({ effort: 'low', summary: 'auto' });
      expect(body.text).toEqual({ verbosity: 'high', format: { type: 'text' } });
    });
  });

  describe('history translation', () => {
    it('translates chat-shaped tool calls, parallel calls and tool results', async () => {
      await drain(
        await buildAdapter(),
        userReq('gpt-6.1-terra', {
          messages: [
            { role: 'user', content: 'weather and time?' },
            {
              role: 'assistant',
              content: 'Checking.',
              vendorRaw: {
                role: 'assistant',
                content: 'Checking.',
                tool_calls: [
                  { id: 'call_a', type: 'function', function: { name: 'weather', arguments: '{"c":"x"}' } },
                  { id: 'call_b', type: 'function', function: { name: 'time', arguments: '{}' } },
                ],
              },
            },
            { role: 'tool', content: '"sunny"', vendorRaw: { role: 'tool', tool_call_id: 'call_a', content: '"sunny"' } },
            { role: 'tool', content: '"noon"', vendorRaw: { role: 'tool', tool_call_id: 'call_b', content: '"noon"' } },
          ],
        }),
      );
      expect(lastBody().input).toEqual([
        { role: 'user', content: 'weather and time?' },
        { role: 'assistant', content: 'Checking.' },
        { type: 'function_call', call_id: 'call_a', name: 'weather', arguments: '{"c":"x"}' },
        { type: 'function_call', call_id: 'call_b', name: 'time', arguments: '{}' },
        { type: 'function_call_output', call_id: 'call_a', output: '"sunny"' },
        { type: 'function_call_output', call_id: 'call_b', output: '"noon"' },
      ]);
    });

    it('skips the assistant message when tool-call text is empty', async () => {
      await drain(
        await buildAdapter(),
        userReq('gpt-6.1-terra', {
          messages: [
            { role: 'user', content: 'go' },
            {
              role: 'assistant',
              content: '',
              vendorRaw: {
                role: 'assistant',
                content: null,
                tool_calls: [{ id: 'call_a', type: 'function', function: { name: 'f', arguments: '{}' } }],
              },
            },
          ],
        }),
      );
      expect(lastBody().input).toEqual([
        { role: 'user', content: 'go' },
        { type: 'function_call', call_id: 'call_a', name: 'f', arguments: '{}' },
      ]);
    });

    it('passes plain messages through and other vendorRaw as-is', async () => {
      const raw = { role: 'user', content: 'raw one' };
      await drain(
        await buildAdapter(),
        userReq('gpt-6.1-terra', {
          messages: [
            { role: 'user', content: 'a' },
            { role: 'assistant', content: 'b' },
            { role: 'user', content: 'raw one', vendorRaw: raw },
          ],
        }),
      );
      expect(lastBody().input).toEqual([
        { role: 'user', content: 'a' },
        { role: 'assistant', content: 'b' },
        raw,
      ]);
    });

    it('translates ContentBlock arrays', async () => {
      await drain(
        await buildAdapter(),
        userReq('gpt-6.1-terra', {
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'look' },
                { type: 'image', source: { kind: 'url', data: 'https://x/y.png' } },
                { type: 'image', source: { kind: 'base64', data: 'QUJD', mimeType: 'image/jpeg' } },
              ],
            },
            { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
            {
              role: 'user',
              content: [
                { type: 'toolResult', toolCallId: 'call_z', content: { v: 1 } },
                { type: 'text', text: 'thanks' },
              ],
            },
          ],
        }),
      );
      expect(lastBody().input).toEqual([
        {
          role: 'user',
          content: [
            { type: 'input_text', text: 'look' },
            { type: 'input_image', image_url: 'https://x/y.png' },
            { type: 'input_image', image_url: 'data:image/jpeg;base64,QUJD' },
          ],
        },
        { role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] },
        { type: 'function_call_output', call_id: 'call_z', output: '{"v":1}' },
        { role: 'user', content: [{ type: 'input_text', text: 'thanks' }] },
      ]);
    });
  });

  describe('events', () => {
    it('emits tokens and ends with stop plus usage math', async () => {
      programResponses([
        { type: 'response.created' },
        { type: 'response.output_text.delta', delta: 'Hel' },
        { type: 'response.output_text.delta', delta: 'lo' },
        completed(),
      ]);
      const events = await drain(await buildAdapter(), userReq());
      expect(events.filter((e) => e.type === 'token').map((e) => (e as { text: string }).text)).toEqual([
        'Hel',
        'lo',
      ]);
      const end = events[events.length - 1] as Extract<LlmEvent, { type: 'end' }>;
      expect(end.type).toBe('end');
      expect(end.finishReason).toBe('stop');
      expect(end.usage).toEqual({
        inputTokens: 60,
        outputTokens: 20,
        totalTokens: 120,
        cacheReadTokens: 30,
        cacheWriteTokens: 10,
      });
      expect(end.clientTiming).toBeDefined();
    });

    it('emits toolCallStart then toolCall (parallel) and ends with tool', async () => {
      programResponses([
        fnCall('1', 'weather', '', 'response.output_item.added'),
        { type: 'response.function_call_arguments.delta', delta: '{"c"' },
        fnCall('1', 'weather', '{"c":"x"}', 'response.output_item.done'),
        fnCall('2', 'time', '', 'response.output_item.added'),
        fnCall('2', 'time', '{}', 'response.output_item.done'),
        completed(),
      ]);
      const events = await drain(await buildAdapter(), userReq());
      expect(events.map((e) => e.type)).toEqual([
        'toolCallStart',
        'toolCallStart',
        'toolCall',
        'toolCall',
        'end',
      ]);
      expect(events[0]).toEqual({ type: 'toolCallStart', id: 'call_1', name: 'weather' });
      expect(events[2]).toEqual({ type: 'toolCall', id: 'call_1', name: 'weather', arguments: { c: 'x' } });
      expect(events[3]).toEqual({ type: 'toolCall', id: 'call_2', name: 'time', arguments: {} });
      expect((events[4] as { finishReason: string }).finishReason).toBe('tool');
    });

    it('falls back to {} for invalid tool-call JSON', async () => {
      programResponses([
        fnCall('1', 'f', '', 'response.output_item.added'),
        fnCall('1', 'f', '{"broken', 'response.output_item.done'),
        completed(),
      ]);
      const events = await drain(await buildAdapter(), userReq());
      const call = events.find((e) => e.type === 'toolCall') as { arguments: unknown };
      expect(call.arguments).toEqual({});
    });

    it.each([
      ['max_output_tokens', 'length'],
      ['content_filter', 'filtered'],
      ['something_else', 'stop'],
    ])('maps incomplete %s to %s', async (reason, finish) => {
      programResponses([
        { type: 'response.output_text.delta', delta: 'partial' },
        {
          type: 'response.incomplete',
          response: { status: 'incomplete', incomplete_details: { reason }, usage: usage() },
        },
      ]);
      const events = await drain(await buildAdapter(), userReq());
      const end = events[events.length - 1] as Extract<LlmEvent, { type: 'end' }>;
      expect(end.finishReason).toBe(finish);
      expect(end.rawReason).toBe(reason);
    });

    it('does not emit tool calls from an incomplete response', async () => {
      programResponses([
        fnCall('1', 'f', '{"a":', 'response.output_item.done'),
        {
          type: 'response.incomplete',
          response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: usage() },
        },
      ]);
      const events = await drain(await buildAdapter(), userReq());
      expect(events.some((e) => e.type === 'toolCall')).toBe(false);
    });

    it('throws on response.failed', async () => {
      programResponses([
        {
          type: 'response.failed',
          response: { status: 'failed', error: { code: 'server_error', message: 'boom' } },
        },
      ]);
      await expect(drain(await buildAdapter(), userReq())).rejects.toThrow(/boom/);
    });

    it('throws on an error event', async () => {
      programResponses([{ type: 'error', code: 'x', message: 'bad thing' }]);
      await expect(drain(await buildAdapter(), userReq())).rejects.toThrow(/bad thing/);
    });

    it('throws when the stream produces nothing', async () => {
      programResponses([{ type: 'response.created' }]);
      await expect(drain(await buildAdapter(), userReq())).rejects.toThrow(/no data/);
    });
    it('throws when the stream is cut off after a tool call with no terminal event', async () => {
      programResponses([fnCall('1', 'f', '{"a":1}', 'response.output_item.done')]);
      await expect(drain(await buildAdapter(), userReq())).rejects.toThrow(/without a terminal event/);
    });

    it('throws when text is cut off with no terminal event', async () => {
      programResponses([{ type: 'response.output_text.delta', delta: 'Hello wor' }]);
      await expect(drain(await buildAdapter(), userReq())).rejects.toThrow(/without a terminal event/);
    });
  });

  describe('abort', () => {
    it('returns end aborted without calling the API when pre-aborted', async () => {
      const ac = new AbortController();
      ac.abort();
      const events = await drain(await buildAdapter(), userReq('gpt-6.1-terra', { signal: ac.signal }));
      expect(events).toEqual([{ type: 'end', finishReason: 'aborted' }]);
      expect(mocks.responsesCreate).not.toHaveBeenCalled();
    });

    it('ends aborted when the stream ends quietly after a mid-stream abort', async () => {
      const ac = new AbortController();
      mocks.responsesCreate.mockResolvedValue({
        async *[Symbol.asyncIterator]() {
          yield { type: 'response.created' };
          ac.abort();
        },
      });
      const events = await drain(await buildAdapter(), userReq('gpt-6.1-terra', { signal: ac.signal }));
      expect(events).toEqual([{ type: 'end', finishReason: 'aborted' }]);
    });

    it('maps an APIUserAbortError from create() to end aborted', async () => {
      const err = new Error('Request aborted.');
      err.name = 'APIUserAbortError';
      mocks.responsesCreate.mockRejectedValue(err);
      const events = await drain(await buildAdapter(), userReq());
      expect(events).toEqual([{ type: 'end', finishReason: 'aborted' }]);
    });
  });
});
