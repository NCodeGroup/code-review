// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  credentials,
  credentialVariables,
  envName,
  inputEnvName,
  parseVariables,
  resolveSettings,
  settings,
} from '../src/options.ts';

const resolve = (env: NodeJS.ProcessEnv, variables: Record<string, string> = {}) =>
  Object.fromEntries(
    resolveSettings(env, parseVariables(JSON.stringify(variables))).map((r) => [r.input, [r.value, r.source]]),
  );

test('a setting is its input, then its environment variable, then its variable, then its default', () => {
  const variables = { NCODE_REVIEW_PROVIDER: 'copilot' };
  assert.deepEqual(resolve({}, variables)['provider'], ['copilot', 'variable']);
  assert.deepEqual(resolve({ NCODE_REVIEW_PROVIDER: 'bedrock' }, variables)['provider'], ['bedrock', 'environment']);
  assert.deepEqual(
    resolve({ NCODE_REVIEW_PROVIDER: 'bedrock', NCODE_REVIEW_INPUT_PROVIDER: 'anthropic' }, variables)['provider'],
    ['anthropic', 'input'],
  );
  assert.deepEqual(resolve({})['provider'], ['auto', 'default']);
});

test('an empty value is not set at any level', () => {
  const env = {
    NCODE_REVIEW_INPUT_PROVIDER: '',
    NCODE_REVIEW_PROVIDER: '  ',
    CODE_REVIEW_PROVIDER: '',
  };
  assert.deepEqual(resolve(env, { NCODE_REVIEW_PROVIDER: 'copilot' })['provider'], ['copilot', 'variable']);
  assert.deepEqual(resolve(env, { NCODE_REVIEW_PROVIDER: '' })['provider'], ['auto', 'default']);
});

test('the older CODE_REVIEW_ environment name works and the canonical one wins', () => {
  assert.deepEqual(resolve({ CODE_REVIEW_MAX_RUN_USD: '5' })['max-run-usd'], ['5', 'environment']);
  assert.deepEqual(resolve({ CODE_REVIEW_MAX_RUN_USD: '5', NCODE_REVIEW_MAX_RUN_USD: '7' })['max-run-usd'], [
    '7',
    'environment',
  ]);
});

test('a variable matches by name without regard to case, and only a setting reads one', () => {
  assert.deepEqual(resolve({}, { ncode_review_rule_checks: 'off', NCODE_REVIEW_UNKNOWN: 'x' })['rule-checks'], [
    'off',
    'variable',
  ]);
  assert.equal('unknown' in resolve({}, { NCODE_REVIEW_UNKNOWN: 'x' }), false);
});

test('every setting has its default and a name of its own', () => {
  const resolved = resolve({});
  assert.deepEqual(
    Object.keys(resolved),
    settings.map((s) => s.input),
  );
  assert.equal(new Set(settings.map((s) => envName(s.input))).size, settings.length);
  assert.equal(new Set(settings.map((s) => inputEnvName(s.input))).size, settings.length);
  assert.equal(envName('review-forks'), 'NCODE_REVIEW_REVIEW_FORKS');
  assert.equal(envName('app-client-id'), 'NCODE_REVIEW_APP_CLIENT_ID');
  assert.equal(inputEnvName('max-run-usd'), 'NCODE_REVIEW_INPUT_MAX_RUN_USD');
});

test('a credential is never a setting, and one found among the variables is named to warn about', () => {
  const names = new Set(settings.map((s) => s.input));
  for (const { input } of credentials) assert.equal(names.has(input), false, input);
  const variables = parseVariables(
    JSON.stringify({
      NCODE_REVIEW_COPILOT_TOKEN: 'ghp_x',
      NCODE_REVIEW_PROVIDER: 'copilot',
      NCODE_REVIEW_APP_PRIVATE_KEY: '',
    }),
  );
  assert.deepEqual(credentialVariables(variables), ['NCODE_REVIEW_COPILOT_TOKEN']);
});

test('the variables input is the vars context as JSON, and anything else is an error that says so', () => {
  assert.equal(parseVariables(undefined).size, 0);
  assert.equal(parseVariables('').size, 0);
  assert.equal(parseVariables('{}').size, 0);
  assert.equal(parseVariables('{"A":"1","B":2}').size, 1);
  assert.throws(() => parseVariables('not json'), /toJSON\(vars\).*isn't valid JSON/);
  assert.throws(() => parseVariables('[1]'), /toJSON\(vars\).*JSON object/);
  assert.throws(() => parseVariables('"text"'), /toJSON\(vars\).*JSON object/);
});

// The step as action.yml runs it: node's own entry, the input values in NCODE_REVIEW_INPUT_*, the variables as JSON.
function runStep(env: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'options-'));
  try {
    const output = path.join(dir, 'output');
    writeFileSync(output, '');
    const run = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'options.ts')], {
      encoding: 'utf8',
      env: {
        PATH: process.env['PATH'] ?? '',
        ...(process.env['SystemRoot'] ? { SystemRoot: process.env['SystemRoot'] } : {}),
        GITHUB_OUTPUT: output,
        ...env,
      },
    });
    const outputs = Object.fromEntries(
      readFileSync(output, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    );
    return { status: run.status, stdout: run.stdout, outputs };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the step writes every setting as an output and says where each non-default value came from', () => {
  const run = runStep({
    NCODE_REVIEW_VARIABLES: JSON.stringify({ NCODE_REVIEW_PROVIDER: 'copilot', NCODE_REVIEW_REVIEW_FORKS: 'true' }),
    NCODE_REVIEW_INPUT_REVIEW_FORKS: 'false',
    NCODE_REVIEW_MAX_RUN_USD: '9',
  });
  assert.equal(run.status, 0);
  assert.deepEqual(
    Object.keys(run.outputs),
    settings.map((s) => s.input),
  );
  assert.equal(run.outputs['provider'], 'copilot');
  assert.equal(run.outputs['review-forks'], 'false');
  assert.equal(run.outputs['max-run-usd'], '9');
  assert.equal(run.outputs['pr-path'], 'pr');
  assert.match(run.stdout, /Setting provider is copilot, from the NCODE_REVIEW_PROVIDER variable\./);
  assert.match(run.stdout, /Setting review-forks is false, from the review-forks input\./);
  assert.match(run.stdout, /Setting max-run-usd is 9, from the NCODE_REVIEW_MAX_RUN_USD environment variable\./);
  assert.doesNotMatch(run.stdout, /Setting pr-path/);
});

test('the step runs with nothing set, warns about a credential variable without printing it, and fails on bad input', () => {
  assert.equal(runStep({}).outputs['provider'], 'auto');
  const warned = runStep({ NCODE_REVIEW_VARIABLES: '{"NCODE_REVIEW_BEDROCK_API_KEY":"super-secret-value"}' });
  assert.equal(warned.status, 0);
  assert.match(warned.stdout, /::warning::The variable NCODE_REVIEW_BEDROCK_API_KEY is a credential and is ignored/);
  assert.doesNotMatch(warned.stdout, /super-secret-value/);
  const bad = runStep({ NCODE_REVIEW_VARIABLES: 'oops' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /::error::The variables input must be/);
  const multiline = runStep({ NCODE_REVIEW_VARIABLES: '{"NCODE_REVIEW_TIERS":"a\\nb"}' });
  assert.equal(multiline.status, 1);
  assert.match(multiline.stdout, /::error::The tiers setting must be one line\./);
});

test('the step fails with a clear error when GITHUB_OUTPUT is missing', () => {
  const run = runStep({ GITHUB_OUTPUT: '' });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /::error::GITHUB_OUTPUT isn't set\./);
});
