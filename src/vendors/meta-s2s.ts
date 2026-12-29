import type { AdapterManifest } from '../types.js';

/**
 * Meta Muse Realtime Voice for the llm verb (speech-to-speech). Its own
 * credential, apart from the `meta` chat vendor: someone adds it on purpose
 * for realtime voice.
 *
 * Credential-only: feature-server runs the session itself (through the media
 * server). Stored as `{api_key}`; the llm verb reads it when the verb names no
 * `auth`.
 */
export const metaS2sManifest: AdapterManifest = {
  vendor: 'meta_s2s',
  displayName: 'Meta Muse Realtime Voice',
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
          help: 'A Meta Model API key from dev.meta.ai with access to Muse Realtime Voice.',
        },
      ],
    },
  ],
  knownModels: [],
  supportsModelListing: false,
  docsUrl: 'https://dev.meta.ai/docs/muse-realtime-voice',
  credentialOnly: true,
  category: 's2s',
};
