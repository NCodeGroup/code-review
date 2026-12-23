// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

// The action's settings, resolved in one place (ADR-1018). Every setting has one canonical name, NCODE_REVIEW_<NAME>,
// and an action input of the same name in kebab case. A composite action can't read the `vars` or `secrets` contexts, so
// a repository or organization variable reaches it only when the caller passes `variables: ${{ toJSON(vars) }}`; the
// first step runs this file with the runner's own node, before setup-node, and imports no npm package.
//
// A setting's value is the first nonempty one of: its input, then its NCODE_REVIEW_ environment variable (or the older
// CODE_REVIEW_ one) in the calling job or step, then the variable of that name, then its default. An empty value is
// "not set" at every level, because a workflow expression can't tell an empty string from an absent value.
//
// Credentials are not settings: they come only from inputs and the environment, and a variable holds plain text, so a
// credential found among the variables is never used.

import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeLog } from './log.ts';

export interface Setting {
  readonly input: string;
  readonly default: string;
}

// The defaults live here, not in action.yml, since an input a caller passes empty must fall through to the next level
// and action.yml gives every one of these inputs an empty default.
export const settings: readonly Setting[] = [
  { input: 'provider', default: 'auto' },
  { input: 'approve', default: 'false' },
  { input: 'review-forks', default: 'false' },
  { input: 'pr-path', default: 'pr' },
  { input: 'base-path', default: 'base' },
  { input: 'max-run-usd', default: '' },
  { input: 'verification', default: '' },
  { input: 'tiers', default: '' },
  { input: 'synthesis-effort', default: '' },
  { input: 'rule-checks', default: '' },
  { input: 'shadow', default: '' },
  { input: 'shadow-rate', default: '' },
  { input: 'app-client-id', default: 'Iv23liAbZt44tgephpLC' },
  { input: 'approver-client-id', default: 'Iv23liDPFX1K6NjGIr9i' },
  { input: 'federation-rule-id', default: 'fdrl_019dXaBRa2Zo1UazugiQwWZ3' },
  { input: 'organization-id', default: 'e9301a37-092f-47c8-9b24-188808b1d576' },
  { input: 'service-account-id', default: 'svac_012yav3w3rfhH5i9bAgoWLHe' },
  { input: 'workspace-id', default: 'wrkspc_019f5RLk5SG4XWE8XKwWFHZh' },
];

// Resolved in action.yml's own expressions, never from a variable. A credential with `environment` takes its input, then
// its NCODE_REVIEW_ and older CODE_REVIEW_ environment variables. The others take their input alone: a job's environment
// reaches every step, the review step's included, which must never hold the app's keys.
export interface Credential {
  readonly input: string;
  readonly environment: boolean;
}

export const credentials: readonly Credential[] = [
  { input: 'bedrock-api-key', environment: true },
  { input: 'anthropic-api-key', environment: true },
  { input: 'copilot-token', environment: true },
  { input: 'github-token', environment: false },
  { input: 'app-private-key', environment: false },
  { input: 'approver-private-key', environment: false },
];

export function envName(input: string): string {
  return `NCODE_REVIEW_${input.toUpperCase().replaceAll('-', '_')}`;
}

// How action.yml hands this step an input's value.
export function inputEnvName(input: string): string {
  return `NCODE_REVIEW_INPUT_${input.toUpperCase().replaceAll('-', '_')}`;
}

export type Source = 'input' | 'environment' | 'variable' | 'default';

export interface Resolution {
  readonly input: string;
  readonly value: string;
  readonly source: Source;
  // The name the value came from, for the log.
  readonly from: string;
}

function present(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function parseVariables(json: string | undefined): Map<string, string> {
  if (!present(json)) return new Map();
  let parsed: unknown;
  try {
    parsed = JSON.parse(json ?? '');
  } catch {
    throw new Error("The variables input must be `${{ toJSON(vars) }}`, and it isn't valid JSON.");
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('The variables input must be `${{ toJSON(vars) }}`, a JSON object of variable names and values.');
  }
  // A variable's name is case-insensitive in GitHub, so match it that way.
  return new Map(
    Object.entries(parsed)
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
      .map(([name, value]) => [name.toUpperCase(), value]),
  );
}

// The variables named as a credential, to warn about: they are plain text and never used.
export function credentialVariables(variables: ReadonlyMap<string, string>): string[] {
  return credentials
    .map((credential) => envName(credential.input))
    .filter((name) => present(variables.get(name)) !== undefined);
}

export function resolveSettings(env: NodeJS.ProcessEnv, variables: ReadonlyMap<string, string>): Resolution[] {
  return settings.map(({ input, default: fallback }) => {
    const name = envName(input);
    const legacy = name.slice(1);
    const fromInput = present(env[inputEnvName(input)]);
    if (fromInput !== undefined) return { input, value: fromInput, source: 'input', from: `the ${input} input` };
    for (const candidate of [name, legacy]) {
      const fromEnvironment = present(env[candidate]);
      if (fromEnvironment !== undefined)
        return { input, value: fromEnvironment, source: 'environment', from: `the ${candidate} environment variable` };
    }
    const fromVariable = present(variables.get(name));
    if (fromVariable !== undefined)
      return { input, value: fromVariable, source: 'variable', from: `the ${name} variable` };
    return { input, value: fallback, source: 'default', from: 'its default' };
  });
}

export function run(env: NodeJS.ProcessEnv = process.env): void {
  const variables = parseVariables(env['NCODE_REVIEW_VARIABLES']);
  for (const name of credentialVariables(variables)) {
    writeLog(
      `::warning::The variable ${name} is a credential and is ignored: a variable is plain text. Store it as a secret and pass it with the matching input.`,
    );
  }
  const resolutions = resolveSettings(env, variables);
  for (const { input, value } of resolutions) {
    if (/[\r\n]/.test(value)) throw new Error(`The ${input} setting must be one line.`);
  }
  const file = env['GITHUB_OUTPUT'];
  if (!file) throw new Error("GITHUB_OUTPUT isn't set.");
  appendFileSync(file, resolutions.map(({ input, value }) => `${input}=${value}\n`).join(''));
  for (const { input, value, source, from } of resolutions) {
    if (source !== 'default') writeLog(`Setting ${input} is ${value}, from ${from}.`);
  }
}

// Run as the action's first step, not when a test imports it.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run();
  } catch (error) {
    writeLog(`::error::${(error as Error).message}`);
    process.exitCode = 1;
  }
}
