// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

import { execFileSync } from 'node:child_process';
import {
  closeSync,
  constants,
  fstatSync,
  mkdtempSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CreateSessionOptions, MessageOptions, Tool } from '@microsoft/copilot-sdk';
import { isInside, type AgentRequest, type AgentResult, type AgentRun, type CallRecord } from './agent.ts';
import { modelIds } from './config.ts';
import { writeLog } from './log.ts';

const outputLimit = 32_000;
const patternLimit = 1000;
const searchTimeoutMs = 10_000;
const searchBufferLimit = 1024 * 1024;
const listVisitLimit = 20_000;
const listResultLimit = 500;

interface CopilotSession {
  sendAndWait(options: MessageOptions, timeout: number): Promise<{ data: { content: string } } | undefined>;
  disconnect(): Promise<void>;
  rpc: {
    usage: {
      getMetrics(): Promise<{
        totalPremiumRequestCost: number;
        modelMetrics: Record<
          string,
          { usage: { inputTokens: number; outputTokens: number }; requests: { count: number } } | undefined
        >;
      }>;
    };
  };
}

interface CopilotClient {
  createSession(options: CreateSessionOptions): Promise<CopilotSession>;
  stop(): Promise<Error[]>;
}

async function createClient(home: string, token: string): Promise<CopilotClient> {
  const { CopilotClient, RuntimeConnection } = await import('@microsoft/copilot-sdk');
  return new CopilotClient({
    mode: 'empty',
    runtime: RuntimeConnection.forSpawnedStdio({
      baseDirectory: home,
      workingDirectory: home,
      env: { PATH: process.env['PATH'] ?? '', HOME: home, TMPDIR: home },
    }),
    github: { token, useLoggedInUser: false },
  });
}

// Copilot's structured output rejects numeric bounds, so send the remaining schema and enforce bounds locally.
function copilotSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const { minimum: _minimum, maximum: _maximum, ...out } = schema;
  if (out['properties'] && typeof out['properties'] === 'object' && !Array.isArray(out['properties'])) {
    out['properties'] = Object.fromEntries(
      Object.entries(out['properties']).map(([key, value]) => [
        key,
        value && typeof value === 'object' && !Array.isArray(value)
          ? copilotSchema(value as Record<string, unknown>)
          : value,
      ]),
    );
  }
  if (out['items'] && typeof out['items'] === 'object' && !Array.isArray(out['items']))
    out['items'] = copilotSchema(out['items'] as Record<string, unknown>);
  return out;
}

function validateNumericBounds(schema: Record<string, unknown>, value: unknown): void {
  if (typeof value === 'number') {
    if (typeof schema['minimum'] === 'number' && value < schema['minimum'])
      throw new Error('Response is below its minimum.');
    if (typeof schema['maximum'] === 'number' && value > schema['maximum'])
      throw new Error('Response exceeds its maximum.');
  } else if (Array.isArray(value) && schema['items'] && typeof schema['items'] === 'object') {
    for (const item of value) validateNumericBounds(schema['items'] as Record<string, unknown>, item);
  } else if (value && typeof value === 'object' && schema['properties'] && typeof schema['properties'] === 'object') {
    for (const [key, property] of Object.entries(schema['properties'])) {
      if (property && typeof property === 'object')
        validateNumericBounds(property as Record<string, unknown>, (value as Record<string, unknown>)[key]);
    }
  }
}

function safePath(root: string, value: string): string {
  const resolved = path.resolve(root, value);
  const relative = path.relative(root, resolved);
  if (relative.split(path.sep).includes('.git') || !isInside(root, resolved))
    throw new Error('Only files inside the checkout may be read.');
  const actual = realpathSync(resolved);
  if (path.relative(realpathSync(root), actual).split(path.sep).includes('.git'))
    throw new Error('Git metadata may not be read.');
  return actual;
}

export function copilotTools(checkout: string): Tool<{ path: string; pattern: string }>[] {
  const schema = {
    type: 'object',
    properties: { path: { type: 'string' }, pattern: { type: 'string' } },
    required: ['path', 'pattern'],
    additionalProperties: false,
  };
  return [
    {
      name: 'read_checkout',
      description: 'Read a file in the checkout. Use path for the file and leave pattern empty.',
      parameters: schema,
      skipPermission: true,
      handler: ({ path: file }) => {
        const resolved = safePath(checkout, file);
        // Check the opened file, not just its path: a parent symlink can be swapped after safePath.
        // Linux's /proc/self/fd exposes the actual opened target for this second check.
        const fd = openSync(resolved, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          if (!fstatSync(fd).isFile()) throw new Error('Not a regular file.');
          if (process.platform !== 'linux') throw new Error('Checkout file reads require Linux.');
          safePath(checkout, realpathSync(`/proc/self/fd/${fd}`));
          const buffer = Buffer.alloc(outputLimit + 1);
          const size = readSync(fd, buffer, 0, buffer.length, 0);
          return (
            buffer.subarray(0, Math.min(size, outputLimit)).toString('utf8') +
            (size > outputLimit ? '\n[truncated]' : '')
          );
        } finally {
          closeSync(fd);
        }
      },
    },
    {
      name: 'search_checkout',
      description: 'Search tracked checkout files with a Git extended regular expression in pattern; leave path empty.',
      parameters: schema,
      skipPermission: true,
      handler: ({ pattern }) => {
        if (!pattern || pattern.length > patternLimit || pattern.includes('\0'))
          throw new Error('Invalid search pattern.');
        try {
          return execFileSync(
            'git',
            ['-C', checkout, 'grep', '--no-color', '-n', '-I', '-E', '-e', pattern, '--', '.'],
            {
              encoding: 'utf8',
              timeout: searchTimeoutMs,
              maxBuffer: searchBufferLimit,
              env: {
                PATH: process.env['PATH'] ?? '',
                HOME: tmpdir(),
                GIT_CONFIG_NOSYSTEM: '1',
                GIT_CONFIG_GLOBAL: '/dev/null',
                GIT_TERMINAL_PROMPT: '0',
                GIT_OPTIONAL_LOCKS: '0',
              },
            },
          ).slice(0, outputLimit);
        } catch (error) {
          if (typeof error === 'object' && error !== null && 'status' in error && error.status === 1)
            return 'No matches.';
          throw error;
        }
      },
    },
    {
      name: 'list_checkout',
      description: 'List checkout paths matching a glob pattern; leave path empty.',
      parameters: schema,
      skipPermission: true,
      handler: ({ pattern }) => {
        if (!pattern || pattern.length > patternLimit || path.isAbsolute(pattern) || pattern.split('/').includes('..'))
          throw new Error('Invalid glob pattern.');
        const found: string[] = [];
        const dirs = [''];
        let visited = 0;
        while (dirs.length && visited < listVisitLimit && found.length < listResultLimit) {
          const dir = dirs.pop()!;
          for (const entry of readdirSync(path.join(checkout, dir), { withFileTypes: true })) {
            if (++visited > listVisitLimit) break;
            if (entry.name === '.git' || entry.isSymbolicLink()) continue;
            const name = path.join(dir, entry.name);
            if (path.matchesGlob(name, pattern)) {
              found.push(name);
              if (found.length === listResultLimit) break;
            }
            if (entry.isDirectory()) dirs.push(name);
          }
        }
        return found.join('\n').slice(0, outputLimit);
      },
    },
  ];
}

export async function runCopilot<T>(
  run: AgentRun,
  request: AgentRequest,
  clientFactory: (home: string, token: string) => Promise<CopilotClient> = createClient,
): Promise<AgentResult<T>> {
  const started = Date.now();
  const model = modelIds.copilot[request.tier];
  const record: CallRecord = {
    role: request.role,
    provider: 'copilot',
    model,
    costUsd: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    turns: 0,
    durationMs: 0,
    startedAt: started,
    outcome: 'error',
  };
  if (!run.copilotToken) return { output: undefined, records: [record], error: 'Copilot token is missing.' };
  try {
    const home = mkdtempSync(path.join(tmpdir(), 'code-review-copilot-'));
    try {
      const client = await clientFactory(home, run.copilotToken);
      try {
        const tools = run.checkout ? copilotTools(run.checkout) : [];
        const session = await client.createSession({
          model,
          workingDirectory: home,
          systemMessage: { mode: 'replace', content: request.systemPrompt },
          tools: { definitions: tools, availableTools: tools.map((tool) => `custom:${tool.name}`) },
          instructions: { skipCustomInstructions: true },
          execution: { maxToolTurns: request.maxTurns },
          state: { infiniteSessions: { enabled: false }, enableCrossSessionStore: false },
          ...(request.effort ? { inference: { reasoningEffort: request.effort } } : {}),
          events: {
            streaming: true,
            onEvent: (event) => {
              if (
                record.firstResponseMs === undefined &&
                (event.type === 'assistant.message_delta' || event.type === 'assistant.message')
              ) {
                record.firstResponseMs = Date.now() - started;
                request.onFirstResponse?.();
              }
            },
          },
        });
        try {
          const response = await session.sendAndWait(
            {
              prompt: Array.isArray(request.prompt) ? request.prompt.join('\n\n') : request.prompt,
              responseSchema: copilotSchema(request.schema),
            },
            request.apiTimeoutMs ?? 300_000,
          );
          if (!response) throw new Error('Copilot returned no response.');
          const metrics = await session.rpc.usage.getMetrics();
          record.copilotPremiumRequests = metrics.totalPremiumRequestCost;
          const usage = metrics.modelMetrics[model]?.usage;
          record.copilotUsageAvailable = usage !== undefined;
          record.inputTokens = usage?.inputTokens ?? 0;
          record.outputTokens = usage?.outputTokens ?? 0;
          record.turns = metrics.modelMetrics[model]?.requests.count ?? 0;
          const output = JSON.parse(response.data.content) as T;
          validateNumericBounds(request.schema, output);
          record.outcome = 'success';
          return { output, records: [record] };
        } finally {
          try {
            await session.disconnect();
          } catch {
            writeLog('::warning::Copilot session disconnect failed.');
          }
        }
      } finally {
        try {
          if ((await client.stop()).length) writeLog('::warning::Copilot runtime cleanup reported errors.');
        } catch {
          writeLog('::warning::Copilot runtime cleanup failed.');
        }
      }
    } finally {
      try {
        rmSync(home, { recursive: true, force: true });
      } catch {
        writeLog('::warning::Copilot temporary directory cleanup failed.');
      }
    }
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).split(run.copilotToken).join('[redacted]');
    record.outcome = 'error';
    return { output: undefined, records: [record], error: message };
  } finally {
    record.durationMs = Date.now() - started;
  }
}
