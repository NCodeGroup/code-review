// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

// Picks the run's provider: Bedrock when the run has a key Bedrock accepts, else the Claude API through the Anthropic
// login (ADR-1015).

import { bedrockRegion, modelIds, type Provider } from './config.ts';
import type { Credentials } from './credentials.ts';
import { envValue } from './env.ts';
import { NoProviderError } from './no-provider.ts';

export interface ProviderChoice {
  provider: Provider;
  reason: string;
  // Bedrock throttled the run's key or was over its quota when the run chose its provider, a refusal that can pass.
  // False when Bedrock accepted the key or refused it (HTTP 401 or 403), and when the run has no key.
  bedrockThrottled: boolean;
}

const bedrockQuotaErrors = new Set(['ThrottlingException', 'ServiceQuotaExceededException']);

// A one-token call to Bedrock with the run's key; says why Bedrock refused it, and whether it throttled the key, or
// undefined. A 401 or 403 proves the key is bad (missing, expired or revoked, or without model access). Throttling or a
// used-up quota (a 429, or one of these error types in x-amzn-errortype) means the review couldn't get through either,
// though it can pass. A model still loading (ModelNotReadyException), any other answer, or none, goes on with Bedrock.
async function bedrockRefusal(
  key: string,
  fetchFn: typeof fetch,
): Promise<{ reason: string; throttled: boolean } | undefined> {
  try {
    const response = await fetchFn(
      `https://bedrock-runtime.${bedrockRegion}.amazonaws.com/model/${encodeURIComponent(modelIds.bedrock.haiku)}/invoke`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          anthropic_version: 'bedrock-2023-05-31',
          max_tokens: 1,
          messages: [{ role: 'user', content: 'ping' }],
        }),
      },
    );
    if (response.status === 401 || response.status === 403) {
      return { reason: `Bedrock refused the key: HTTP ${response.status}`, throttled: false };
    }
    const errorType = (response.headers.get('x-amzn-errortype') ?? '').split(':')[0] ?? '';
    if (bedrockQuotaErrors.has(errorType) || (response.status === 429 && errorType !== 'ModelNotReadyException')) {
      const type = errorType ? ` ${errorType}` : '';
      return {
        reason: `Bedrock is throttling the key or over its quota: HTTP ${response.status}${type}`,
        throttled: true,
      };
    }
  } catch {
    // A network failure here says nothing about the key.
  }
  return undefined;
}

// Anthropic's refusal when the organization's API credits are used up: "Your credit balance is too low to access the
// Anthropic API", which Claude Code reports as "Credit balance is too low".
export function creditsRanOut(message: string): boolean {
  return /credit balance/i.test(message);
}

export { creditsRanOutReason } from './credits.ts';

// A one-token call to Anthropic with the run's login; says why the Claude API can't pay for the review, or undefined.
async function anthropicRefusal(credentials: Credentials, fetchFn: typeof fetch): Promise<string | undefined> {
  if (!credentials.anthropic && !credentials.anthropicKey) return 'no Anthropic login configured';
  try {
    const response = await fetchFn('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        ...(credentials.anthropicKey
          ? { 'x-api-key': credentials.anthropicKey }
          : { authorization: `Bearer ${await credentials.anthropic!.token()}` }),
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: modelIds.anthropic.haiku,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }],
      }),
    });
    if (response.ok) return undefined;
    const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    return creditsRanOut(body.error?.message ?? '')
      ? 'the Anthropic organization has no API credits (not linked yet, or used up)'
      : `Anthropic returned HTTP ${response.status}`;
  } catch (error) {
    return `Anthropic login failed: ${(error as Error).message}`;
  }
}

// Bedrock first (ADR-1015): a run whose Bedrock key Bedrock accepts reviews there, without logging in to Anthropic or
// calling the Claude API. Without a key, or when Bedrock refuses or throttles it, the Claude API pays when a one-token
// call there succeeds; otherwise there is no provider, and the reason names both. `bedrockThrottled` carries whether
// Bedrock's refusal can pass, which decides whether the run may move to Bedrock partway (`bedrockFallbackFor`).
export async function chooseProvider(
  credentials: Credentials,
  fetchFn: typeof fetch = fetch,
  selection = envValue('CODE_REVIEW_PROVIDER') ?? 'auto',
): Promise<ProviderChoice> {
  if (!['auto', 'bedrock', 'anthropic', 'copilot'].includes(selection))
    throw new Error('NCODE_REVIEW_PROVIDER must be auto, bedrock, anthropic or copilot.');
  if (selection === 'copilot') {
    if (!credentials.copilotToken) throw new Error('NCODE_REVIEW_COPILOT_TOKEN is required for Copilot.');
    return { provider: 'copilot', reason: 'GitHub Copilot, explicitly selected', bedrockThrottled: false };
  }
  if (selection === 'bedrock') {
    if (!credentials.bedrockKey) throw new Error('NCODE_REVIEW_BEDROCK_API_KEY is required for Bedrock.');
    const refusal = await bedrockRefusal(credentials.bedrockKey, fetchFn);
    if (refusal) throw new Error(refusal.reason);
    return { provider: 'bedrock', reason: 'Bedrock, explicitly selected', bedrockThrottled: false };
  }
  if (selection === 'anthropic') {
    const refusal = await anthropicRefusal(credentials, fetchFn);
    if (refusal) throw new Error(refusal);
    return { provider: 'anthropic', reason: 'the Claude API, explicitly selected', bedrockThrottled: false };
  }
  let bedrock = 'the run has no Bedrock key';
  let bedrockThrottled = false;
  if (credentials.bedrockKey) {
    const refusal = await bedrockRefusal(credentials.bedrockKey, fetchFn);
    if (!refusal) {
      return {
        provider: 'bedrock',
        reason: 'Bedrock, because the run has a Bedrock key that Bedrock accepts',
        bedrockThrottled: false,
      };
    }
    bedrock = refusal.reason;
    bedrockThrottled = refusal.throttled;
  }
  const anthropic = await anthropicRefusal(credentials, fetchFn);
  if (!anthropic) return { provider: 'anthropic', reason: `the Claude API, because ${bedrock}`, bedrockThrottled };
  throw new NoProviderError(`${bedrock}, and ${anthropic}`);
}
