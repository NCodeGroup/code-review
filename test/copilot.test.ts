// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { copilotSchema, copilotTools, runCopilot, validateNumericBounds } from '../src/copilot.ts';
import { secretValues } from '../src/credentials.ts';
import { chooseProvider } from '../src/provider.ts';

test('explicit provider selection never silently switches to another provider', async () => {
  const calls: string[] = [];
  const fetchFn: typeof fetch = async (input) => {
    calls.push(String(input));
    return new Response('', { status: 403 });
  };
  const credentials = { bedrockKey: 'bedrock', anthropicKey: 'anthropic', copilotToken: 'copilot' };
  assert.equal((await chooseProvider(credentials, fetchFn, 'copilot')).provider, 'copilot');
  assert.deepEqual(calls, []);
  await assert.rejects(chooseProvider(credentials, fetchFn, 'bedrock'), /Bedrock refused/);
  assert.equal(calls.length, 1);
  await assert.rejects(chooseProvider(credentials, fetchFn, 'anthropic'), /Anthropic returned HTTP 403/);
  assert.equal(calls.length, 2);
  await assert.rejects(chooseProvider({}, fetchFn, 'copilot'), /CODE_REVIEW_COPILOT_TOKEN/);
  await assert.rejects(chooseProvider({}, fetchFn, 'bedrock'), /NCODE_REVIEW_BEDROCK_API_KEY/);
  await assert.rejects(chooseProvider({}, fetchFn, 'invalid'), /CODE_REVIEW_PROVIDER/);
  assert.deepEqual(secretValues(credentials), ['bedrock', 'anthropic', 'copilot']);
});

test('Anthropic API keys use the x-api-key header in explicit and automatic selection', async () => {
  const headers: Headers[] = [];
  const fetchFn: typeof fetch = async (_input, init) => {
    headers.push(new Headers(init?.headers));
    return new Response('{}', { status: 200 });
  };
  assert.equal((await chooseProvider({ anthropicKey: 'key' }, fetchFn, 'anthropic')).provider, 'anthropic');
  assert.equal((await chooseProvider({ anthropicKey: 'key' }, fetchFn, 'auto')).provider, 'anthropic');
  for (const header of headers) {
    assert.equal(header.get('x-api-key'), 'key');
    assert.equal(header.get('authorization'), null);
  }
});

test('Copilot checkout tools bound reads and reject outside paths and Git metadata', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'copilot-tools-test-'));
  const checkout = path.join(root, 'checkout');
  mkdirSync(path.join(checkout, '.git'), { recursive: true });
  writeFileSync(path.join(checkout, 'small.txt'), 'hello');
  writeFileSync(path.join(checkout, 'large.txt'), 'x'.repeat(50_000));
  writeFileSync(path.join(checkout, '.git', 'config'), 'private git metadata');
  writeFileSync(path.join(root, 'outside.txt'), 'outside secret');
  symlinkSync(path.join(root, 'outside.txt'), path.join(checkout, 'outside-link'));
  symlinkSync(path.join(checkout, '.git', 'config'), path.join(checkout, 'git-link'));
  const tools = copilotTools(checkout);
  const read = tools.find((tool) => tool.name === 'read_checkout')!.handler!;
  const list = tools.find((tool) => tool.name === 'list_checkout')!.handler!;
  const invocation = { sessionId: 'test', toolCallId: 'test', toolName: 'test', arguments: {} };
  const readPath = (file: string) => read({ path: file, pattern: '' }, invocation);
  try {
    assert.equal(await readPath('small.txt'), 'hello');
    const large = await readPath('large.txt');
    assert.equal(large, `${'x'.repeat(32_000)}\n[truncated]`);
    assert.throws(() => readPath('../outside.txt'), /inside the checkout/);
    assert.throws(() => readPath('outside-link'), /inside the checkout/);
    assert.throws(() => readPath('.git/config'), /inside the checkout/);
    assert.throws(() => readPath('git-link'), /Git metadata/);
    const listed = await list({ path: '', pattern: '**' }, invocation);
    assert.doesNotMatch(String(listed), /\.git|outside-link|git-link/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Copilot fails clearly without a token and records unknown dollar cost', async () => {
  const result = await runCopilot(
    { provider: 'copilot', proxyUrl: '' },
    { role: 'test', tier: 'haiku', systemPrompt: '', prompt: '', schema: {}, maxTurns: 1, budgetUsd: 1 },
  );
  assert.match(result.error ?? '', /token is missing/i);
  assert.equal(result.records[0]?.costUsd, null);
});

test('Copilot output schemas remove unsupported numeric bounds but enforce them locally', () => {
  const schema = {
    type: 'object',
    properties: {
      findings: {
        type: 'array',
        items: { type: 'object', properties: { minimum: { type: 'number', minimum: 0, maximum: 1 } } },
      },
    },
  };
  assert.deepEqual(copilotSchema(schema), {
    type: 'object',
    properties: {
      findings: { type: 'array', items: { type: 'object', properties: { minimum: { type: 'number' } } } },
    },
  });
  assert.doesNotThrow(() => validateNumericBounds(schema, { findings: [{ minimum: 0.5 }] }));
  assert.throws(() => validateNumericBounds(schema, { findings: [{ minimum: -1 }] }), /minimum/);
  assert.throws(() => validateNumericBounds(schema, { findings: [{ minimum: 2 }] }), /maximum/);
});
