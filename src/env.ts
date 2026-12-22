// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

// Reading the action's environment variables. Nothing here imports an npm package: the acknowledgement runs it with the
// runner's own node, before pnpm install.

function canonicalName(name: string): string {
  if (name === 'CODE_REVIEW_BEDROCK_KEY') return 'NCODE_REVIEW_BEDROCK_API_KEY';
  return name.startsWith('CODE_REVIEW_') ? `N${name}` : name;
}

// The bot-specific spelling wins when present; old CODE_REVIEW_ names remain supported.
export function envValue(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env[canonicalName(name)] ?? env[name];
}

export function required(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const value = envValue(name, env);
  if (!value) throw new Error(`${canonicalName(name)} isn't set.`);
  return value;
}

// Reads a variable and removes it from the environment, so nothing started later inherits it.
export function take(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = envValue(name, env);
  delete env[canonicalName(name)];
  delete env[name];
  return value || undefined;
}
