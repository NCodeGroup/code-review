// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock, test } from 'node:test';
import { runAgent, type AgentRequest } from '../src/agent.ts';
import { copilotTools, runCopilot } from '../src/copilot.ts';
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

test('an empty canonical provider defaults to auto without reviving the legacy selection', async () => {
  const canonical = process.env['NCODE_REVIEW_PROVIDER'];
  const legacy = process.env['CODE_REVIEW_PROVIDER'];
  try {
    process.env['CODE_REVIEW_PROVIDER'] = 'copilot';
    for (const value of ['', '  ']) {
      process.env['NCODE_REVIEW_PROVIDER'] = value;
      const fetchFn: typeof fetch = async () => new Response('{}', { status: 200 });
      assert.equal((await chooseProvider({ bedrockKey: 'key' }, fetchFn)).provider, 'bedrock');
    }
  } finally {
    if (canonical === undefined) delete process.env['NCODE_REVIEW_PROVIDER'];
    else process.env['NCODE_REVIEW_PROVIDER'] = canonical;
    if (legacy === undefined) delete process.env['CODE_REVIEW_PROVIDER'];
    else process.env['CODE_REVIEW_PROVIDER'] = legacy;
  }
});

test('Copilot checkout tools bound reads and reject outside paths and Git metadata', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'copilot-tools-test-'));
  const checkout = path.join(root, 'checkout');
  mkdirSync(checkout);
  const gitEnv = { PATH: process.env['PATH'], HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  execFileSync('git', ['init', '-q', checkout], { env: gitEnv });
  writeFileSync(path.join(checkout, 'small.txt'), 'hello');
  writeFileSync(path.join(checkout, 'exact.txt'), 'x'.repeat(32_000));
  writeFileSync(path.join(checkout, 'large.txt'), 'x'.repeat(32_001));
  writeFileSync(path.join(root, 'outside.txt'), 'outside secret');
  symlinkSync(path.join(root, 'outside.txt'), path.join(checkout, 'outside-link'));
  symlinkSync(path.join(checkout, '.git', 'config'), path.join(checkout, 'git-link'));
  const tools = copilotTools(checkout);
  const read = tools.find((tool) => tool.name === 'read_checkout')!.handler!;
  const list = tools.find((tool) => tool.name === 'list_checkout')!.handler!;
  const search = tools.find((tool) => tool.name === 'search_checkout')!.handler!;
  const invocation = { sessionId: 'test', toolCallId: 'test', toolName: 'test', arguments: {} };
  const readPath = (file: string) => read({ path: file, pattern: '' }, invocation);
  try {
    assert.equal(await readPath('small.txt'), 'hello');
    assert.equal(await readPath('exact.txt'), 'x'.repeat(32_000));
    const large = await readPath('large.txt');
    assert.equal(large, `${'x'.repeat(32_000)}\n[truncated]`);
    assert.throws(() => readPath('../outside.txt'), /inside the checkout/);
    assert.throws(() => readPath('outside-link'), /inside the checkout/);
    assert.throws(() => readPath('.git/config'), /inside the checkout/);
    assert.throws(() => readPath('git-link'), /Git metadata/);
    assert.throws(() => readPath('.'), /Not a regular file/);
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      assert.throws(() => readPath('small.txt'), /require Linux/);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
    for (const pattern of ['', '../outside', '/etc/*', 'x'.repeat(1001)]) {
      assert.throws(() => list({ path: '', pattern }, invocation), /Invalid glob/);
    }
    assert.equal(await list({ path: '', pattern: 'x'.repeat(1000) }, invocation), '');
    const listed = await list({ path: '', pattern: '**' }, invocation);
    assert.doesNotMatch(String(listed), /\.git|outside-link|git-link/);
    execFileSync('git', ['-C', checkout, 'add', '--', 'small.txt', 'large.txt', 'outside-link'], { env: gitEnv });
    assert.match(String(await search({ path: '', pattern: 'hello' }, invocation)), /small\.txt:1:hello/);
    assert.equal(String(await search({ path: '', pattern: 'x' }, invocation)).length, 32_000);
    assert.equal(await search({ path: '', pattern: 'outside secret' }, invocation), 'No matches.');
    assert.equal(await search({ path: '', pattern: 'absent' }, invocation), 'No matches.');
    assert.equal(await search({ path: '', pattern: 'z'.repeat(1000) }, invocation), 'No matches.');
    for (const pattern of ['', '\0', 'x'.repeat(1001)]) {
      assert.throws(() => search({ path: '', pattern }, invocation), /Invalid search pattern/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Copilot list returns at most 500 matching entries in one directory', async () => {
  const checkout = mkdtempSync(path.join(tmpdir(), 'copilot-list-test-'));
  try {
    for (let i = 0; i < 501; i++) writeFileSync(path.join(checkout, `${i}.txt`), '');
    const list = copilotTools(checkout).find((tool) => tool.name === 'list_checkout')!.handler!;
    const invocation = { sessionId: 'test', toolCallId: 'test', toolName: 'test', arguments: {} };
    const result = await list({ path: '', pattern: '*.txt' }, invocation);
    assert.equal(String(result).split('\n').length, 500);
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
});

test('Copilot fails clearly without a token and records unknown dollar cost', async () => {
  const result = await runAgent(
    { provider: 'copilot', proxyUrl: '' },
    { role: 'test', tier: 'haiku', systemPrompt: '', prompt: '', schema: {}, maxTurns: 1, budgetUsd: 1 },
  );
  assert.match(result.error ?? '', /token is missing/i);
  assert.equal(result.records[0]?.costUsd, null);
  assert.equal(result.records[0]?.provider, 'copilot');
});

test('Copilot runtime validates schemas, records usage, and preserves results when cleanup fails', async () => {
  const schema = {
    type: 'object',
    properties: {
      findings: {
        type: 'array',
        items: { type: 'object', properties: { minimum: { type: 'number', minimum: 0, maximum: 1 } } },
      },
    },
  };
  const request: AgentRequest = {
    role: 'test',
    tier: 'haiku',
    systemPrompt: '',
    prompt: 'prompt',
    schema,
    maxTurns: 1,
    budgetUsd: 1,
  };
  let transmittedSchema: unknown;
  const cleanup: string[] = [];
  const factory: NonNullable<Parameters<typeof runCopilot>[2]> = async (_home, token) => {
    assert.equal(token, 'test-token');
    return {
      async createSession(options) {
        assert.deepEqual(options.tools?.availableTools, []);
        assert.deepEqual(options.tools?.definitions, []);
        return {
          async sendAndWait(options) {
            transmittedSchema = options.responseSchema;
            return { data: { content: JSON.stringify({ findings: [{ minimum: 0 }, { minimum: 1 }] }) } };
          },
          async disconnect() {
            cleanup.push('disconnect');
            throw new Error('test-token');
          },
          rpc: {
            usage: {
              async getMetrics() {
                return {
                  totalPremiumRequestCost: 2.5,
                  modelMetrics: {
                    'claude-haiku-5.5': { usage: { inputTokens: 12, outputTokens: 7 }, requests: { count: 2 } },
                  },
                };
              },
            },
          },
        };
      },
      async stop() {
        cleanup.push('stop');
        return [new Error('test-token')];
      },
    };
  };
  const warn = mock.method(console, 'log', () => {});
  try {
    const result = await runCopilot(
      { provider: 'copilot', proxyUrl: '', copilotToken: 'test-token' },
      request,
      factory,
    );
    assert.deepEqual(result.output, { findings: [{ minimum: 0 }, { minimum: 1 }] });
    assert.equal(result.records[0]?.outcome, 'success');
    assert.equal(result.records[0]?.copilotPremiumRequests, 2.5);
    assert.equal(result.records[0]?.copilotUsageAvailable, true);
    assert.equal(result.records[0]?.inputTokens, 12);
    assert.equal(result.records[0]?.outputTokens, 7);
    assert.equal(result.records[0]?.turns, 2);
    assert.deepEqual(cleanup, ['disconnect', 'stop']);
    assert.equal(warn.mock.callCount(), 2);
    assert.doesNotMatch(JSON.stringify(warn.mock.calls), /test-token/);
  } finally {
    warn.mock.restore();
  }
  assert.deepEqual(transmittedSchema, {
    type: 'object',
    properties: {
      findings: { type: 'array', items: { type: 'object', properties: { minimum: { type: 'number' } } } },
    },
  });
});

test('Copilot marks missing model usage as unavailable even when a call succeeds', async () => {
  const factory: NonNullable<Parameters<typeof runCopilot>[2]> = async () => ({
    async createSession() {
      return {
        async sendAndWait() {
          return { data: { content: 'true' } };
        },
        async disconnect() {},
        rpc: {
          usage: {
            async getMetrics() {
              return { totalPremiumRequestCost: 1, modelMetrics: {} };
            },
          },
        },
      };
    },
    async stop() {
      return [];
    },
  });
  const result = await runCopilot(
    { provider: 'copilot', proxyUrl: '', copilotToken: 'test-token' },
    { role: 'test', tier: 'haiku', systemPrompt: '', prompt: '', schema: {}, maxTurns: 1, budgetUsd: 1 },
    factory,
  );
  assert.equal(result.output, true);
  assert.equal(result.records[0]?.outcome, 'success');
  assert.equal(result.records[0]?.copilotUsageAvailable, false);
  assert.equal(result.records[0]?.copilotPremiumRequests, 1);
});

test('Copilot runtime reports missing responses, invalid bounds and redacts errors without losing cleanup failures', async () => {
  const request: AgentRequest = {
    role: 'test',
    tier: 'haiku',
    systemPrompt: '',
    prompt: '',
    maxTurns: 1,
    budgetUsd: 1,
    schema: { type: 'number', minimum: 0, maximum: 1 },
  };
  for (const [content, expected] of [
    [undefined, /no response/i],
    ['-0.01', /minimum/],
    ['1.01', /maximum/],
    ['throw', /\[redacted\]/],
  ] as const) {
    const factory: NonNullable<Parameters<typeof runCopilot>[2]> = async () => ({
      async createSession() {
        return {
          async sendAndWait() {
            if (content === 'throw') throw new Error('request test-token failed');
            return content === undefined ? undefined : { data: { content } };
          },
          async disconnect() {
            throw new Error('test-token');
          },
          rpc: {
            usage: {
              async getMetrics() {
                return { totalPremiumRequestCost: 1, modelMetrics: {} };
              },
            },
          },
        };
      },
      async stop() {
        throw new Error('test-token');
      },
    });
    const warn = mock.method(console, 'log', () => {});
    try {
      const result = await runCopilot(
        { provider: 'copilot', proxyUrl: '', copilotToken: 'test-token' },
        request,
        factory,
      );
      assert.match(result.error ?? '', expected);
      assert.doesNotMatch(JSON.stringify(result), /test-token/);
      assert.equal(result.records[0]?.outcome, 'error');
      if (content === '-0.01' || content === '1.01') assert.equal(result.records[0]?.copilotPremiumRequests, 1);
      if (content === '-0.01' || content === '1.01') assert.equal(result.records[0]?.copilotUsageAvailable, false);
      assert.equal(warn.mock.callCount(), 2);
      assert.doesNotMatch(JSON.stringify(warn.mock.calls), /test-token/);
    } finally {
      warn.mock.restore();
    }
  }
});
