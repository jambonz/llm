import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  modelsList: vi.fn(),
  ctorOpts: [] as unknown[],
}));

vi.mock('openai', () => {
  class MockOpenAI {
    chat = { completions: { create: mocks.create } };
    models = { list: mocks.modelsList };
    constructor(opts: unknown) {
      mocks.ctorOpts.push(opts);
    }
  }
  return { default: MockOpenAI };
});

import { minimaxFactory } from '../../../src/adapters/openai/index.js';
import type { PromptRequest } from '../../../src/types.js';

function minimalStream(): AsyncIterable<Record<string, unknown>> {
  return {
    async *[Symbol.asyncIterator]() {
      yield { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
    },
  };
}

function newAdapter() {
  const adapter = minimaxFactory.create();
  adapter.init({ kind: 'apiKey', apiKey: 'minimax-test' });
  return adapter;
}

async function bodyFor(extra: Partial<PromptRequest> = {}): Promise<Record<string, unknown>> {
  mocks.create.mockResolvedValue(minimalStream());
  const req: PromptRequest = { model: 'MiniMax-M4', messages: [{ role: 'user', content: 'hi' }], ...extra };
  // eslint-disable-next-line no-empty
  for await (const _ of newAdapter().stream(req)) {
  }
  return mocks.create.mock.calls[0]![0] as Record<string, unknown>;
}

describe('minimax adapter', () => {
  beforeEach(() => {
    mocks.create.mockReset();
    mocks.modelsList.mockReset();
    mocks.ctorOpts.length = 0;
  });

  it('defaults baseURL to the MiniMax API', async () => {
    await bodyFor();
    expect(mocks.ctorOpts[0]).toMatchObject({ baseURL: 'https://api.minimax.io/v1' });
  });

  it.each(['MiniMax-M4-Highspeed', 'MiniMax-M4', 'MiniMax-M3.1-Flash'])(
    'sends reasoning_effort low for %s',
    async (model) => {
      const body = await bodyFor({ model });
      expect(body.reasoning_effort).toBe('low');
    },
  );

  it('matches model ids case-insensitively', async () => {
    expect((await bodyFor({ model: 'minimax-m4-highspeed' })).reasoning_effort).toBe('low');
    mocks.create.mockReset();
    expect((await bodyFor({ model: 'MINIMAX-M3' })).thinking).toEqual({ type: 'disabled' });
  });

  it('disables thinking on MiniMax-M3 so <think> stays out of content', async () => {
    const body = await bodyFor({ model: 'MiniMax-M3' });
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(Object.prototype.hasOwnProperty.call(body, 'reasoning_effort')).toBe(false);
  });

  it('leaves DeepSeek-Flash and unknown models untouched', async () => {
    for (const model of ['DeepSeek-Flash', 'some-future-model']) {
      mocks.create.mockReset();
      const body = await bodyFor({ model });
      expect(Object.prototype.hasOwnProperty.call(body, 'reasoning_effort')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(body, 'thinking')).toBe(false);
    }
  });

  it('lets the caller override defaults via providerParams', async () => {
    const body = await bodyFor({ providerParams: { reasoning_effort: 'high', top_p: 0.5 } });
    expect(body.reasoning_effort).toBe('high');
    expect(body.top_p).toBe(0.5);
  });

  it('hides retired M2 models from the live model list', async () => {
    mocks.modelsList.mockResolvedValue({
      data: [
        { id: 'DeepSeek-Flash', object: 'model' },
        { id: 'MiniMax-M4', object: 'model' },
        { id: 'MiniMax-M2.7', object: 'model' },
        { id: 'MiniMax-M2.5-highspeed', object: 'model' },
        { id: 'MiniMax-M2', object: 'model' },
      ],
    });
    const ids = (await newAdapter().listAvailableModels()).map((m) => m.id);
    expect(ids).toEqual(expect.arrayContaining(['DeepSeek-Flash', 'MiniMax-M4']));
    expect(ids.some((id) => id.startsWith('MiniMax-M2'))).toBe(false);
  });
});
