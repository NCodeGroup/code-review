// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

// The contract between action.yml, the settings registry in src/options.ts, the engine and the README (ADR-1018): every
// setting is resolved the same way, and a setting one of them has, they all have.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { credentials, envName, inputEnvName, settings } from '../src/options.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface Manifest {
  inputs: Record<string, { default?: string; required?: boolean }>;
  runs: { steps: { id?: string; env?: Record<string, string> }[] };
}
const manifest = parse(readFileSync(path.join(root, 'action.yml'), 'utf8')) as Manifest;
const readme = readFileSync(path.join(root, 'README.md'), 'utf8');

const legacyName = (input: string) =>
  input === 'bedrock-api-key' ? 'CODE_REVIEW_BEDROCK_KEY' : envName(input).slice(1);
// `inputs.approve` is not a use of `inputs.approver-private-key`.
const inputUse = (input: string) => new RegExp(`inputs\\.${input}(?![\\w-])`);

test('the action has an input for every setting and every credential, and the variables input, and no other', () => {
  assert.deepEqual(
    Object.keys(manifest.inputs).sort(),
    [...settings.map((s) => s.input), ...credentials.map((c) => c.input), 'variables'].sort(),
  );
});

test('every setting input defaults to empty, so a caller passing it empty falls through to the next level', () => {
  for (const { input } of settings) assert.equal(manifest.inputs[input]?.default, '', input);
  assert.equal(manifest.inputs['variables']?.default, '');
  for (const { input } of credentials) {
    if (input === 'github-token') assert.equal(manifest.inputs[input]?.default, '${{ github.token }}');
    else if (input !== 'app-private-key') assert.equal(manifest.inputs[input]?.default, '', input);
  }
});

test("only the options step reads a setting's input, and it hands each one on as NCODE_REVIEW_INPUT_*", () => {
  const options = manifest.runs.steps.find((step) => step.id === 'options');
  assert.ok(options?.env);
  assert.deepEqual(
    Object.keys(options.env).sort(),
    ['NCODE_REVIEW_VARIABLES', ...settings.map((s) => inputEnvName(s.input))].sort(),
  );
  assert.equal(options.env['NCODE_REVIEW_VARIABLES'], '${{ inputs.variables }}');
  for (const { input } of settings) assert.equal(options.env[inputEnvName(input)], `\${{ inputs.${input} }}`, input);
  for (const step of manifest.runs.steps.filter((s) => s.id !== 'options')) {
    const text = JSON.stringify(step);
    for (const { input } of settings) assert.doesNotMatch(text, inputUse(input), `${step.id}: ${input}`);
    assert.doesNotMatch(text, inputUse('variables'), step.id);
  }
});

// GitHub evaluates an expression in a description too, and fails to load the action on one it can't resolve.
// The match runs over the whole text, so an expression wrapped across lines of a folded description is found too.
const unresolvableExpression = /\$\{\{[\s\S]*?\b(vars|secrets)\b[\s\S]*?\}\}/;
const withoutComments = (text: string) =>
  text
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('#'))
    .join('\n');

test('the expression guard flags vars and secrets expressions, wrapped or not, and passes the others', () => {
  for (const bad of [
    'description: The variables, as `${{ toJSON(vars) }}`.',
    'description: >-\n  as `${{ toJSON(\n  secrets) }}`',
    'description: ${{ secrets.NCODE_REVIEW_COPILOT_TOKEN }}',
  ])
    assert.match(withoutComments(bad), unresolvableExpression, bad);
  for (const good of [
    'default: ${{ github.token }}',
    'NCODE_REVIEW_PROVIDER: ${{ steps.options.outputs.provider }}',
    '# a comment may name ${{ toJSON(vars) }}',
    'description: The caller passes the toJSON function of vars.',
  ])
    assert.doesNotMatch(withoutComments(good), unresolvableExpression, good);
});

test("action.yml holds no expression GitHub can't resolve", () => {
  assert.doesNotMatch(withoutComments(readFileSync(path.join(root, 'action.yml'), 'utf8')), unresolvableExpression);
});

test('a credential is read from its input and, for the model credentials, the environment, and no step reads vars', () => {
  const text = readFileSync(path.join(root, 'action.yml'), 'utf8');
  assert.doesNotMatch(text, /\bvars\./);
  assert.doesNotMatch(text, /\bsecrets\./);
  for (const { input, environment } of credentials) {
    const name = envName(input);
    const expression = `inputs.${input} || env.${name} || env.${legacyName(input)}`;
    assert.equal(text.includes(expression), environment, input);
    // A job's environment reaches every step, so an app key or the read token may come from the input alone.
    if (!environment) assert.ok(!text.includes(`env.${name}`), input);
  }
});

test('every setting and credential the engine reads from its environment is registered', () => {
  const internal = new Set(
    [
      'APP_TOKEN',
      'APPROVER',
      'APPROVER_LOGIN',
      'APPROVER_TOKEN',
      'CHECK_RUN_ID',
      'CHECK_RUN_SHA',
      'COMMENT_ID',
      'HEAD_SHA',
      'INSTALL_OUTCOME',
      'ISSUES_TOKEN',
      'OUT',
      'PNPM_OUTCOME',
      'PUBLISH_OUTCOME',
      'REVIEW_OUTCOME',
      'SETUP_OUTCOME',
      'VARIABLES',
    ].map((name) => `NCODE_REVIEW_${name}`),
  );
  const registered = new Set([
    ...settings.map((s) => envName(s.input)),
    ...credentials.map((c) => envName(c.input)),
    ...internal,
  ]);
  const read = new Set<string>();
  for (const file of readdirSync(path.join(root, 'src')).filter((f) => f.endsWith('.ts'))) {
    // env.ts maps the older names and reads only names its callers pass, and options.ts is the registry: neither reads a setting.
    if (file === 'env.ts' || file === 'options.ts') continue;
    for (const [, name = ''] of readFileSync(path.join(root, 'src', file), 'utf8').matchAll(
      /'(N?CODE_REVIEW_[A-Z_]+)'/g,
    ))
      read.add(name.startsWith('N') ? name : `N${name}`);
  }
  // The older name of the Bedrock key.
  read.delete('NCODE_REVIEW_BEDROCK_KEY');
  assert.ok(read.size > 10, 'the scan finds the names the engine reads');
  assert.deepEqual([...read].filter((name) => !registered.has(name)).sort(), []);
});

test('the README documents every input and every setting by its input name and its environment name', () => {
  for (const input of Object.keys(manifest.inputs))
    assert.ok(readme.includes(`| \`${input}\` |`), `${input} has no row`);
  for (const { input } of settings) assert.ok(readme.includes(`\`${envName(input)}\``), envName(input));
});
