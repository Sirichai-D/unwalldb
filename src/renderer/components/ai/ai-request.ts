// The send pipeline of the AI features: fresh config, external-provider acknowledgement, ask.
import { addAiAck, hasAiAck } from './ai-ack-state';
import type { AiConfigSnapshot, AiPayloadPreview, AiQueryRequest, AiQueryResponse } from '../../../shared/types/ai';

/** Distributes over the modes, so each keeps its own fields */
type WithoutEnvelope<T> = T extends unknown ? Omit<T, 'requestId' | 'settingsVersion'> : never;
export type AiRequestBody = WithoutEnvelope<AiQueryRequest>;

export type AiRequestOutcome =
  | { kind: 'done'; response: AiQueryResponse }
  | { kind: 'error'; error: string }
  | { kind: 'cancelled' }
  | { kind: 'declined' }
  | { kind: 'stale' };

export const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export const activeProvider = (config: AiConfigSnapshot) =>
  config.settings.model ? config.providers.find((p) => p.id === config.settings.providerId) : undefined;

/** Never throws. Cancelling is the caller's job: cancelRequest(requestId), then report stale */
export async function runAiRequest(
  body: AiRequestBody,
  hooks: {
    requestId: string;
    /** The caller no longer wants this request: nothing more is sent */
    isStale(): boolean;
    /** Asked only for an external provider not yet acknowledged */
    acknowledge(preview: AiPayloadPreview): Promise<boolean>;
    /** May return the body to send instead: whether history may go depends on the settings */
    onConfig?(config: AiConfigSnapshot): AiRequestBody | void;
    /** Changes the request after the acknowledgement, just before it is sent */
    prepare?(request: AiQueryRequest): Promise<AiQueryRequest>;
    /** Right after ask() is called, before the answer */
    onSent?(): void;
  },
): Promise<AiRequestOutcome> {
  try {
    const fresh = await window.unwalldbApi.ai.getConfig();
    if (hooks.isStale()) return { kind: 'stale' };
    const replaced = hooks.onConfig?.(fresh);
    if (hooks.isStale()) return { kind: 'stale' };
    const provider = activeProvider(fresh);
    if (!provider) return { kind: 'error', error: 'Set up an AI provider and model first.' };

    const { version } = fresh.settings;
    let request: AiQueryRequest = { ...(replaced ?? body), requestId: hooks.requestId, settingsVersion: version };

    if (provider.kind === 'external' && !hasAiAck(version)) {
      // main works out what the policy limits to; the renderer does not copy that rule
      const result = await window.unwalldbApi.ai.previewPayload(request);
      if (hooks.isStale()) return { kind: 'stale' };
      if (!result.ok) return { kind: 'error', error: result.error };
      const accepted = await hooks.acknowledge(result.preview);
      if (hooks.isStale()) return { kind: 'stale' };
      if (!accepted) return { kind: 'declined' };
      addAiAck(version);
    }

    if (hooks.prepare) {
      request = await hooks.prepare(request);
      if (hooks.isStale()) return { kind: 'stale' };
    }

    const answer = window.unwalldbApi.ai.ask(request);
    hooks.onSent?.();
    const response = await answer;
    if (hooks.isStale()) return { kind: 'stale' };
    if (response.cancelled) return { kind: 'cancelled' };
    if (!response.ok) return { kind: 'error', error: response.error || 'The request failed.' };
    return { kind: 'done', response };
  } catch (err) {
    return hooks.isStale() ? { kind: 'stale' } : { kind: 'error', error: messageOf(err) };
  }
}
