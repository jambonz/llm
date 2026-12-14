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

import { metaFactory } from '../../../src/adapters/openai/index.js';
import { META_DEFAULT_REASONING_EFFORT } from '../../../src/adapters/openai/factory.js';
import type { PromptRequest } from '../../../src/types.js';

function minimalStream(): AsyncIterable<Record<string, unknown>> {
  return {
    async *[Symbol.asyncIterator]() {
      yield { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
    },
  };
}

async function bodyFor(extra: Partial<PromptRequest> = {}): Promise<Record<string, unknown>> {
  mocks.create.mockResolvedValue(minimalStream());
  const adapter = metaFactory.create();
  adapter.init({ kind: 'apiKey', apiKey: 'meta-test' });
  const req: PromptRequest = { model: 'muse-ember-1.1', messages: [{ role: 'user', content: 'hi' }], ...extra };
  // eslint-disable-next-line no-empty
  for await (const _ of adapter.stream(req)) {
  }
  return mocks.create.mock.calls[0]![0] as Record<string, unknown>;
}

describe('meta adapter', () => {
  beforeEach(() => {
    mocks.create.mockReset();
    mocks.ctorOpts.length = 0;
  });

  it('defaults baseURL to the Meta Model API', async () => {
    await bodyFor();
    expect(mocks.ctorOpts[0]).toMatchObject({ baseURL: 'https://api.meta.ai/v1' });
  });

  it('sends a low-latency reasoning_effort by default', async () => {
    const body = await bodyFor();
    expect(body.reasoning_effort).toBe(META_DEFAULT_REASONING_EFFORT);
  });

  it('lets the caller override reasoning_effort via providerParams', async () => {
    const body = await bodyFor({ providerParams: { reasoning_effort: 'high', top_p: 0.5 } });
    expect(body.reasoning_effort).toBe('high');
    expect(body.top_p).toBe(0.5);
  });
});

describe('meta adapter — non-Muse models', () => {
  beforeEach(() => {
    mocks.create.mockReset();
  });

  it('does not add reasoning_effort for a non-Muse model id', async () => {
    const body = await bodyFor({ model: 'llama-4-maverick' });
    expect(Object.prototype.hasOwnProperty.call(body, 'reasoning_effort')).toBe(false);
  });
});
