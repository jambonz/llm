import type {
  AdapterFactory,
  AdapterManifest,
  ApiKeyAuth,
  LlmEvent,
  ModelInfo,
  PromptRequest,
} from '../../types.js';
import { OpenAIAdapter } from './adapter.js';
import { openAIManifest } from './manifest.js';

export const openAIFactory: AdapterFactory<ApiKeyAuth> = {
  vendor: openAIManifest.vendor,
  manifest: openAIManifest,
  create: () => new OpenAIAdapter(),
};

/**
 * DeepSeek alias factory. Wraps the OpenAI adapter but advertises itself as
 * `deepseek` and ships a DeepSeek-specific manifest (different default
 * `baseURL`, different known models, different docsUrl).
 *
 * Consumers call `createLlm({vendor: 'deepseek', auth: {kind: 'apiKey', apiKey}})`
 * and get the OpenAI wire adapter pointed at the DeepSeek endpoint.
 */
const deepseekManifest: AdapterManifest = {
  vendor: 'deepseek',
  displayName: 'DeepSeek',
  authKinds: [
    {
      kind: 'apiKey',
      displayName: 'API Key',
      fields: [
        {
          name: 'apiKey',
          label: 'API Key',
          type: 'password',
          required: true,
          help: 'Get an API key from https://platform.deepseek.com/api_keys',
        },
        {
          name: 'baseURL',
          label: 'Base URL',
          type: 'url',
          required: false,
          default: 'https://api.deepseek.com/v1',
          help: 'Override for self-hosted DeepSeek or proxy endpoints.',
        },
      ],
    },
  ],
  knownModels: [
    {
      id: 'deepseek-v4-flash',
      displayName: 'DeepSeek V4 Flash',
      capabilities: {
        streaming: true,
        tools: true,
        vision: false,
        systemPrompt: true,
        maxContextTokens: 1_000_000,
      },
    },
    {
      id: 'deepseek-v4-pro',
      displayName: 'DeepSeek V4 Pro',
      capabilities: {
        streaming: true,
        tools: true,
        vision: false,
        systemPrompt: true,
        maxContextTokens: 1_000_000,
      },
    },
    {
      id: 'deepseek-chat',
      displayName: 'DeepSeek Chat',
      capabilities: {
        streaming: true,
        tools: true,
        vision: false,
        systemPrompt: true,
        maxContextTokens: 64_000,
      },
      deprecated: true,
    },
    {
      id: 'deepseek-reasoner',
      displayName: 'DeepSeek Reasoner',
      capabilities: {
        streaming: true,
        tools: false,
        vision: false,
        systemPrompt: true,
        maxContextTokens: 64_000,
      },
      deprecated: true,
    },
  ],
  supportsModelListing: true,
  docsUrl: 'https://api-docs.deepseek.com/',
};

class DeepSeekAdapter extends OpenAIAdapter {
  readonly vendor = deepseekManifest.vendor;

  override init(auth: ApiKeyAuth, client?: Parameters<OpenAIAdapter['init']>[1]): void {
    super.init(
      {
        ...auth,
        baseURL: auth.baseURL ?? 'https://api.deepseek.com/v1',
      },
      client,
    );
  }

  protected override knownModels() {
    return deepseekManifest.knownModels;
  }

  // DeepSeek caches automatically server-side; prompt_cache_key is
  // unverified against its param handling — do not forward.
  protected override forwardCacheKey(): boolean {
    return false;
  }
}

export const deepseekFactory: AdapterFactory<ApiKeyAuth> = {
  vendor: deepseekManifest.vendor,
  manifest: deepseekManifest,
  create: () => new DeepSeekAdapter(),
};

/**
 * Baseten alias factory. Wraps the OpenAI adapter but advertises itself as
 * `baseten` and ships a Baseten-specific manifest (different default
 * `baseURL`, different known models, different docsUrl).
 *
 * Baseten exposes two OpenAI-compatible surfaces:
 *   - Model APIs (default): `https://inference.baseten.co/v1` — shared,
 *     curated catalog (DeepSeek, GLM, Kimi, GPT-OSS, etc.). `/v1/models`
 *     returns the live catalog.
 *   - Bridge / Direct: `https://bridge.baseten.co/v1/direct` — routes to a
 *     user's dedicated deployment. Users override `baseURL` for this case.
 *
 * Consumers call `createLlm({vendor: 'baseten', auth: {kind: 'apiKey', apiKey}})`
 * and get the OpenAI wire adapter pointed at the Baseten endpoint.
 */
const basetenManifest: AdapterManifest = {
  vendor: 'baseten',
  displayName: 'Baseten',
  authKinds: [
    {
      kind: 'apiKey',
      displayName: 'API Key',
      fields: [
        {
          name: 'apiKey',
          label: 'API Key',
          type: 'password',
          required: true,
          help: 'Get an API key from https://app.baseten.co/settings/api_keys',
        },
        {
          name: 'baseURL',
          label: 'Base URL',
          type: 'url',
          required: false,
          default: 'https://inference.baseten.co/v1',
          help: 'Defaults to Baseten Model APIs. Set to https://bridge.baseten.co/v1/direct to route to a dedicated deployment.',
        },
      ],
    },
  ],
  knownModels: [
    {
      id: 'deepseek-ai/DeepSeek-V3.1',
      displayName: 'DeepSeek V3.1',
      capabilities: {
        streaming: true,
        tools: true,
        vision: false,
        systemPrompt: true,
        maxContextTokens: 163_840,
      },
    },
    {
      id: 'deepseek-ai/DeepSeek-V4-Pro',
      displayName: 'DeepSeek V4 Pro',
      capabilities: {
        streaming: true,
        tools: true,
        vision: false,
        systemPrompt: true,
        maxContextTokens: 131_072,
      },
    },
    {
      id: 'zai-org/GLM-4.7',
      displayName: 'GLM 4.7',
      capabilities: {
        streaming: true,
        tools: true,
        vision: false,
        systemPrompt: true,
        maxContextTokens: 200_000,
      },
    },
    {
      id: 'zai-org/GLM-5',
      displayName: 'GLM 5',
      capabilities: {
        streaming: true,
        tools: true,
        vision: false,
        systemPrompt: true,
        maxContextTokens: 202_800,
      },
    },
    {
      id: 'moonshotai/Kimi-K2.5',
      displayName: 'Kimi K2.5',
      capabilities: {
        streaming: true,
        tools: true,
        vision: true,
        systemPrompt: true,
        maxContextTokens: 262_000,
      },
    },
    {
      id: 'moonshotai/Kimi-K2.6',
      displayName: 'Kimi K2.6',
      capabilities: {
        streaming: true,
        tools: true,
        vision: true,
        systemPrompt: true,
        maxContextTokens: 262_000,
      },
    },
    {
      id: 'MiniMaxAI/MiniMax-M2.5',
      displayName: 'MiniMax M2.5',
      capabilities: {
        streaming: true,
        tools: true,
        vision: false,
        systemPrompt: true,
        maxContextTokens: 204_000,
      },
    },
    {
      id: 'nvidia/Nemotron-120B-A12B',
      displayName: 'Nemotron Super',
      capabilities: {
        streaming: true,
        tools: true,
        vision: false,
        systemPrompt: true,
        maxContextTokens: 202_800,
      },
    },
    {
      id: 'openai/gpt-oss-120b',
      displayName: 'OpenAI GPT 120B',
      capabilities: {
        streaming: true,
        tools: true,
        vision: false,
        systemPrompt: true,
        maxContextTokens: 128_072,
      },
    },
  ],
  supportsModelListing: true,
  docsUrl: 'https://docs.baseten.co/inference/model-apis/overview',
};

class BasetenAdapter extends OpenAIAdapter {
  readonly vendor = basetenManifest.vendor;

  override init(auth: ApiKeyAuth, client?: Parameters<OpenAIAdapter['init']>[1]): void {
    super.init(
      {
        ...auth,
        baseURL: auth.baseURL ?? 'https://inference.baseten.co/v1',
      },
      client,
    );
  }

  protected override knownModels() {
    return basetenManifest.knownModels;
  }
}

export const basetenFactory: AdapterFactory<ApiKeyAuth> = {
  vendor: basetenManifest.vendor,
  manifest: basetenManifest,
  create: () => new BasetenAdapter(),
};

/**
 * Moonshot (Kimi) alias factory. Moonshot exposes an OpenAI-compatible
 * Chat Completions surface; the only differences from OpenAI are the default
 * `baseURL` and the model catalog.
 *
 * Note: Moonshot serves a global endpoint (`api.moonshot.ai`) and a China
 * endpoint (`api.moonshot.cn`). We default to the global one; users override
 * `baseURL` for `.cn`. Moonshot only accepts the `tools` calling format (the
 * deprecated `functions` param is unsupported), which is what we already emit.
 *
 * Consumers call `createLlm({vendor: 'moonshot', auth: {kind: 'apiKey', apiKey}})`.
 */
const moonshotManifest: AdapterManifest = {
  vendor: 'moonshot',
  displayName: 'Moonshot (Kimi)',
  authKinds: [
    {
      kind: 'apiKey',
      displayName: 'API Key',
      fields: [
        {
          name: 'apiKey',
          label: 'API Key',
          type: 'password',
          required: true,
          help: 'Get an API key from https://platform.moonshot.ai/console/api-keys',
        },
        {
          name: 'baseURL',
          label: 'Base URL',
          type: 'url',
          required: false,
          default: 'https://api.moonshot.ai/v1',
          help: 'Defaults to the global endpoint. Set to https://api.moonshot.cn/v1 for the China endpoint.',
        },
      ],
    },
  ],
  knownModels: [
    {
      id: 'kimi-k2.6',
      displayName: 'Kimi K2.6',
      capabilities: {
        streaming: true,
        tools: true,
        vision: true,
        systemPrompt: true,
        maxContextTokens: 262_144,
      },
    },
    {
      id: 'kimi-k2.5',
      displayName: 'Kimi K2.5',
      capabilities: {
        streaming: true,
        tools: true,
        vision: true,
        systemPrompt: true,
        maxContextTokens: 262_144,
      },
    },
  ],
  supportsModelListing: true,
  docsUrl: 'https://platform.moonshot.ai/docs',
};

class MoonshotAdapter extends OpenAIAdapter {
  readonly vendor = moonshotManifest.vendor;

  override init(auth: ApiKeyAuth, client?: Parameters<OpenAIAdapter['init']>[1]): void {
    super.init(
      {
        ...auth,
        baseURL: auth.baseURL ?? 'https://api.moonshot.ai/v1',
      },
      client,
    );
  }

  protected override knownModels() {
    return moonshotManifest.knownModels;
  }

  // Moonshot's param handling is strict (e.g. it rejects unknown template
  // kwargs) and prompt_cache_key is unverified against both the native
  // endpoint and Bedrock Mantle deployments — do not forward.
  protected override forwardCacheKey(): boolean {
    return false;
  }
}

export const moonshotFactory: AdapterFactory<ApiKeyAuth> = {
  vendor: moonshotManifest.vendor,
  manifest: moonshotManifest,
  create: () => new MoonshotAdapter(),
};

/**
 * Z.ai (GLM) alias factory. Z.ai's `/api/paas/v4` surface is OpenAI-compatible
 * for chat completions (it accepts the OpenAI request shape and is what the
 * OpenAI SDK should target as its baseURL). Note there is NO OpenAI-style
 * `/models` listing endpoint, so `supportsModelListing` is false and we serve
 * the static known-models list.
 *
 * Note: Coding-Plan subscriptions are served from a *different* endpoint
 * (`https://api.z.ai/api/coding/paas/v4`), not the general one. Users on a
 * Coding Plan must override `baseURL` accordingly.
 *
 * Consumers call `createLlm({vendor: 'zai', auth: {kind: 'apiKey', apiKey}})`.
 */
const zaiManifest: AdapterManifest = {
  vendor: 'zai',
  displayName: 'Z.ai (GLM)',
  authKinds: [
    {
      kind: 'apiKey',
      displayName: 'API Key',
      fields: [
        {
          name: 'apiKey',
          label: 'API Key',
          type: 'password',
          required: true,
          help: 'Get an API key from https://z.ai/manage-apikey/apikey-list',
        },
        {
          name: 'baseURL',
          label: 'Base URL',
          type: 'url',
          required: false,
          default: 'https://api.z.ai/api/paas/v4',
          help: 'Defaults to the general API. Coding-Plan keys must use https://api.z.ai/api/coding/paas/v4.',
        },
      ],
    },
  ],
  knownModels: [
    {
      id: 'glm-5.2',
      displayName: 'GLM-5.2',
      capabilities: {
        streaming: true,
        tools: true,
        vision: false,
        systemPrompt: true,
        maxContextTokens: 1_000_000,
      },
    },
    {
      id: 'glm-4.7',
      displayName: 'GLM-4.7',
      capabilities: {
        streaming: true,
        tools: true,
        vision: false,
        systemPrompt: true,
        maxContextTokens: 200_000,
      },
    },
  ],
  supportsModelListing: false,
  docsUrl: 'https://docs.z.ai/',
};

class ZaiAdapter extends OpenAIAdapter {
  readonly vendor = zaiManifest.vendor;

  override init(auth: ApiKeyAuth, client?: Parameters<OpenAIAdapter['init']>[1]): void {
    super.init(
      {
        ...auth,
        baseURL: auth.baseURL ?? 'https://api.z.ai/api/paas/v4',
      },
      client,
    );
  }

  protected override knownModels() {
    return zaiManifest.knownModels;
  }

  // prompt_cache_key is unverified against Zai's OpenAI-compat endpoint —
  // do not forward.
  protected override forwardCacheKey(): boolean {
    return false;
  }
}

export const zaiFactory: AdapterFactory<ApiKeyAuth> = {
  vendor: zaiManifest.vendor,
  manifest: zaiManifest,
  create: () => new ZaiAdapter(),
};

/**
 * xAI (Grok) alias factory. xAI serves an OpenAI-compatible Chat Completions
 * surface; the only differences from OpenAI are the default `baseURL` and
 * the model catalog.
 *
 * Consumers call `createLlm({vendor: 'xai', auth: {kind: 'apiKey', apiKey}})`.
 */
const xaiManifest: AdapterManifest = {
  vendor: 'xai',
  displayName: 'xAI (Grok)',
  authKinds: [
    {
      kind: 'apiKey',
      displayName: 'API Key',
      fields: [
        {
          name: 'apiKey',
          label: 'API Key',
          type: 'password',
          required: true,
          help: 'Get an API key from https://console.x.ai/team/default/api-keys',
        },
        {
          name: 'baseURL',
          label: 'Base URL',
          type: 'url',
          required: false,
          default: 'https://api.x.ai/v1',
          help: 'Override for proxy endpoints. Defaults to xAI production.',
        },
      ],
    },
  ],
  knownModels: [
    {
      id: 'grok-4.3',
      displayName: 'Grok 4.3',
      capabilities: {
        streaming: true,
        tools: true,
        vision: true,
        systemPrompt: true,
        maxContextTokens: 1_000_000,
      },
    },
    {
      id: 'grok-4.20-0309-reasoning',
      displayName: 'Grok 4.20 (Reasoning)',
      capabilities: {
        streaming: true,
        tools: true,
        vision: true,
        systemPrompt: true,
        maxContextTokens: 1_000_000,
      },
    },
    {
      id: 'grok-4.20-0309-non-reasoning',
      displayName: 'Grok 4.20 (Non-Reasoning)',
      capabilities: {
        streaming: true,
        tools: true,
        vision: true,
        systemPrompt: true,
        maxContextTokens: 1_000_000,
      },
    },
    {
      id: 'grok-4.20-multi-agent-0309',
      displayName: 'Grok 4.20 Multi-Agent',
      capabilities: {
        streaming: true,
        tools: true,
        vision: true,
        systemPrompt: true,
        maxContextTokens: 1_000_000,
      },
    },
  ],
  supportsModelListing: true,
  docsUrl: 'https://docs.x.ai/',
};

class XaiAdapter extends OpenAIAdapter {
  readonly vendor = xaiManifest.vendor;

  override init(auth: ApiKeyAuth, client?: Parameters<OpenAIAdapter['init']>[1]): void {
    super.init(
      {
        ...auth,
        baseURL: auth.baseURL ?? 'https://api.x.ai/v1',
      },
      client,
    );
  }

  protected override knownModels() {
    return xaiManifest.knownModels;
  }

  // xAI caches automatically server-side; prompt_cache_key is unverified
  // against its param handling — do not forward.
  protected override forwardCacheKey(): boolean {
    return false;
  }
}

export const xaiFactory: AdapterFactory<ApiKeyAuth> = {
  vendor: xaiManifest.vendor,
  manifest: xaiManifest,
  create: () => new XaiAdapter(),
};

/**
 * Meta Model API (Muse) alias factory. OpenAI-compatible Chat Completions at
 * api.meta.ai/v1; differs in default `baseURL`, the model catalog and a
 * default `reasoning_effort` (see MetaAdapter.stream).
 *
 * Consumers call `createLlm({vendor: 'meta', auth: {kind: 'apiKey', apiKey}})`.
 */
const META_MUSE_CAPS = {
  streaming: true,
  tools: true,
  vision: true,
  systemPrompt: true,
  maxContextTokens: 1_048_576,
} as const;

const metaManifest: AdapterManifest = {
  vendor: 'meta',
  displayName: 'Meta (Muse)',
  authKinds: [
    {
      kind: 'apiKey',
      displayName: 'API Key',
      fields: [
        {
          name: 'apiKey',
          label: 'API Key',
          type: 'password',
          required: true,
          help: 'Get a MODEL_API_KEY from the Meta Model API dashboard (https://dev.meta.ai)',
        },
        {
          name: 'baseURL',
          label: 'Base URL',
          type: 'url',
          required: false,
          default: 'https://api.meta.ai/v1',
          help: 'Override for proxy endpoints. Defaults to the Meta Model API.',
        },
      ],
    },
  ],
  knownModels: [
    { id: 'muse-ember-1.1', displayName: 'Muse Ember 1.1', capabilities: META_MUSE_CAPS },
    { id: 'muse-ember-1.0', displayName: 'Muse Ember 1.0', capabilities: META_MUSE_CAPS },
    { id: 'muse-spark-1.3', displayName: 'Muse Spark 1.3', capabilities: META_MUSE_CAPS },
    { id: 'muse-wonder-1.0', displayName: 'Muse Wonder 1.0 (preview)', capabilities: META_MUSE_CAPS },
  ],
  supportsModelListing: true,
  docsUrl: 'https://dev.meta.ai/docs/protocols/chat-completions',
};

// Muse models always reason and default to "max" (Ember/Wonder); that is seconds
// to first token, too slow for a voice turn. Callers override via providerParams.
export const META_DEFAULT_REASONING_EFFORT = 'minimal';

class MetaAdapter extends OpenAIAdapter {
  readonly vendor = metaManifest.vendor;

  override init(auth: ApiKeyAuth, client?: Parameters<OpenAIAdapter['init']>[1]): void {
    super.init(
      {
        ...auth,
        baseURL: auth.baseURL ?? 'https://api.meta.ai/v1',
      },
      client,
    );
  }

  override stream(req: PromptRequest): AsyncIterable<LlmEvent> {
    // Only Muse ids are known to take reasoning_effort; leave listed or proxied models alone.
    if (!req.model.startsWith('muse-')) return super.stream(req);
    return super.stream({
      ...req,
      providerParams: { reasoning_effort: META_DEFAULT_REASONING_EFFORT, ...req.providerParams },
    });
  }

  protected override knownModels() {
    return metaManifest.knownModels;
  }

  // Documented but not yet verified live against api.meta.ai.
  protected override forwardCacheKey(): boolean {
    return false;
  }
}

export const metaFactory: AdapterFactory<ApiKeyAuth> = {
  vendor: metaManifest.vendor,
  manifest: metaManifest,
  create: () => new MetaAdapter(),
};

/**
 * MiniMax alias factory. OpenAI-compatible Chat Completions at
 * api.minimax.io/v1, serving MiniMax M-series models and DeepSeek-Flash.
 *
 * Consumers call `createLlm({vendor: 'minimax', auth: {kind: 'apiKey', apiKey}})`.
 */
const MINIMAX_CAPS = {
  streaming: true,
  tools: true,
  vision: true,
  systemPrompt: true,
  maxContextTokens: 1_000_000,
} as const;

const minimaxManifest: AdapterManifest = {
  vendor: 'minimax',
  displayName: 'MiniMax',
  authKinds: [
    {
      kind: 'apiKey',
      displayName: 'API Key',
      fields: [
        {
          name: 'apiKey',
          label: 'API Key',
          type: 'password',
          required: true,
          help: 'Get an API key from the MiniMax platform (https://platform.minimax.io)',
        },
        {
          name: 'baseURL',
          label: 'Base URL',
          type: 'url',
          required: false,
          default: 'https://api.minimax.io/v1',
          help: 'Override for proxy endpoints. Defaults to the MiniMax API.',
        },
      ],
    },
  ],
  knownModels: [
    { id: 'MiniMax-M4-Highspeed', displayName: 'MiniMax M4 Highspeed', capabilities: MINIMAX_CAPS },
    { id: 'MiniMax-M4', displayName: 'MiniMax M4', capabilities: MINIMAX_CAPS },
    { id: 'MiniMax-M3.1-Flash', displayName: 'MiniMax M3.1 Flash', capabilities: MINIMAX_CAPS },
    { id: 'MiniMax-M3', displayName: 'MiniMax M3', capabilities: MINIMAX_CAPS },
    { id: 'DeepSeek-Flash', displayName: 'DeepSeek Flash', capabilities: MINIMAX_CAPS },
  ],
  supportsModelListing: true,
  docsUrl: 'https://platform.minimax.io/docs/api-reference/text-openai-api',
};

// M4/M3.1 reason at "max" by default, which adds up to ~1s to first token on a voice turn.
// M3 ignores reasoning_effort and puts <think> in content unless thinking is disabled.
// DeepSeek-Flash: "low" measured no faster, and "none" hurt answer quality; left as is.
// Keys are lowercase: the API matches model ids case-insensitively.
export const MINIMAX_DEFAULT_PARAMS: Readonly<Record<string, Record<string, unknown>>> = {
  'minimax-m4-highspeed': { reasoning_effort: 'low' },
  'minimax-m4': { reasoning_effort: 'low' },
  'minimax-m3.1-flash': { reasoning_effort: 'low' },
  'minimax-m3': { thinking: { type: 'disabled' } },
};

// The M2 family was retired but is still listed by /models; every call returns 404.
const MINIMAX_RETIRED = /^MiniMax-M2([.-]|$)/i;

class MinimaxAdapter extends OpenAIAdapter {
  readonly vendor = minimaxManifest.vendor;

  override init(auth: ApiKeyAuth, client?: Parameters<OpenAIAdapter['init']>[1]): void {
    super.init(
      {
        ...auth,
        baseURL: auth.baseURL ?? 'https://api.minimax.io/v1',
      },
      client,
    );
  }

  override stream(req: PromptRequest): AsyncIterable<LlmEvent> {
    const defaults = MINIMAX_DEFAULT_PARAMS[req.model.toLowerCase()];
    if (!defaults) return super.stream(req);
    return super.stream({ ...req, providerParams: { ...defaults, ...req.providerParams } });
  }

  override async listAvailableModels(): Promise<ModelInfo[]> {
    const models = await super.listAvailableModels();
    return models.filter((m) => !MINIMAX_RETIRED.test(m.id));
  }

  protected override knownModels() {
    return minimaxManifest.knownModels;
  }

  // Not documented by MiniMax; unverified.
  protected override forwardCacheKey(): boolean {
    return false;
  }
}

export const minimaxFactory: AdapterFactory<ApiKeyAuth> = {
  vendor: minimaxManifest.vendor,
  manifest: minimaxManifest,
  create: () => new MinimaxAdapter(),
};

/**
 * AWS Bedrock "Mantle" alias factory — Bedrock's OpenAI-compatible surface,
 * which resells third-party open-weight models (Z.ai GLM, Moonshot Kimi, xAI
 * Grok, DeepSeek, MiniMax, Qwen, …) behind ONE endpoint and ONE Bedrock API
 * key. This is deliberately vendor-neutral: the model id carries the provider
 * (`zai.glm-5`, `moonshotai.kimi-k2.5`), so a newly-launched Bedrock model is
 * usable by setting `model` — no adapter change and no library release.
 *
 * Prefer this over the per-provider aliases (`zai`, `moonshot`, `xai`) when the
 * credential is a Bedrock API key rather than a native vendor key. Those
 * aliases differ from this one only in their default `baseURL`.
 *
 * Note the path split: most models are served on `/v1`, but xAI models are
 * served ONLY on `/openai/v1`. A `401 "Berm is not enabled"` means the wrong
 * path, not a missing entitlement — override `baseURL` for those.
 *
 * This is NOT the `bedrock` adapter, which speaks Bedrock's native Converse
 * API via the AWS SDK and supports SigV4/IAM auth. Use that one for Anthropic
 * and Amazon Nova models; use this one for the OpenAI-compatible catalog.
 *
 * Consumers call `createLlm({vendor: 'bedrock-mantle', auth: {kind: 'apiKey', apiKey}})`.
 */
const BEDROCK_MANTLE_DEFAULT_BASE_URL = 'https://bedrock-mantle.us-east-1.api.aws/v1';

const bedrockMantleManifest: AdapterManifest = {
  vendor: 'bedrock-mantle',
  displayName: 'AWS Bedrock (OpenAI-compatible)',
  authKinds: [
    {
      kind: 'apiKey',
      displayName: 'API Key',
      fields: [
        {
          name: 'apiKey',
          label: 'Bedrock API Key',
          type: 'password',
          required: true,
          help: 'Generate a long-term Bedrock API key in the AWS console (Amazon Bedrock → API keys).',
        },
        {
          name: 'baseURL',
          label: 'Base URL',
          type: 'url',
          required: false,
          default: BEDROCK_MANTLE_DEFAULT_BASE_URL,
          help: 'Change the region to match your key. xAI models are served only on the /openai/v1 path.',
        },
      ],
    },
  ],
  /* A convenience seed, NOT the source of truth: the live `/v1/models`
   * endpoint is authoritative and grows continuously, which is why
   * `supportsModelListing` is true. Any model the endpoint lists can be used
   * by id without appearing here.
   *
   * AWS publishes no context-window metadata (neither `/v1/models` nor
   * `GetFoundationModel` returns it), so these limits are carried over from
   * the native-vendor manifests above for the same underlying models. Vision
   * follows Bedrock's `inputModalities`. */
  knownModels: [
    {
      id: 'zai.glm-5',
      displayName: 'GLM 5',
      capabilities: {
        streaming: true,
        tools: true,
        vision: false,
        systemPrompt: true,
        maxContextTokens: 202_800,
      },
    },
    {
      id: 'zai.glm-4.7',
      displayName: 'GLM 4.7',
      capabilities: {
        streaming: true,
        tools: true,
        vision: false,
        systemPrompt: true,
        maxContextTokens: 200_000,
      },
    },
    {
      id: 'moonshotai.kimi-k2.5',
      displayName: 'Kimi K2.5',
      capabilities: {
        streaming: true,
        tools: true,
        vision: true,
        systemPrompt: true,
        maxContextTokens: 262_144,
      },
    },
    {
      id: 'xai.grok-4.3',
      displayName: 'Grok 4.3',
      capabilities: {
        streaming: true,
        tools: true,
        vision: true,
        systemPrompt: true,
        maxContextTokens: 1_000_000,
      },
    },
  ],
  supportsModelListing: true,
  docsUrl: 'https://docs.aws.amazon.com/bedrock/latest/userguide/inference-chat-completions.html',
};

class BedrockMantleAdapter extends OpenAIAdapter {
  readonly vendor = bedrockMantleManifest.vendor;

  override init(auth: ApiKeyAuth, client?: Parameters<OpenAIAdapter['init']>[1]): void {
    super.init(
      {
        ...auth,
        baseURL: auth.baseURL ?? BEDROCK_MANTLE_DEFAULT_BASE_URL,
      },
      client,
    );
  }

  protected override knownModels() {
    return bedrockMantleManifest.knownModels;
  }

  // Mantle fronts many third-party runtimes with differing param strictness,
  // and prompt_cache_key is unverified against all of them — do not forward.
  protected override forwardCacheKey(): boolean {
    return false;
  }
}

export const bedrockMantleFactory: AdapterFactory<ApiKeyAuth> = {
  vendor: bedrockMantleManifest.vendor,
  manifest: bedrockMantleManifest,
  create: () => new BedrockMantleAdapter(),
};
