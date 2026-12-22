// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

// The finish step: completes the "Code review" check run when the publish step didn't, so it never stays in progress.
// It runs after the review step, whatever happened to it: the review found no provider, failed, was cancelled, or
// stopped before it began. The reason comes from the review step's status.json, or from the steps' outcomes when there
// is none (finishStatus). Like the acknowledgement, it imports no npm package, so it works even when pnpm install
// failed.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { acknowledgedFrom, finishCheck, finishStatus, stepOutcomesFrom } from './checks.ts';
import { envValue } from './env.ts';
import { githubApi, runUrl } from './github.ts';
import { writeFailure, writeLog } from './log.ts';

function readStatusFile(outDir: string): string | undefined {
  try {
    return readFileSync(path.join(outDir, 'status.json'), 'utf8');
  } catch {
    return undefined;
  }
}

async function main(): Promise<void> {
  const token = envValue('CODE_REVIEW_APP_TOKEN');
  const outDir = envValue('CODE_REVIEW_OUT');
  const repository = process.env['GITHUB_REPOSITORY'];
  if (!token || !outDir || !repository)
    throw new Error('NCODE_REVIEW_APP_TOKEN, NCODE_REVIEW_OUT and GITHUB_REPOSITORY must be set.');
  const acknowledged = acknowledgedFrom(envValue('CODE_REVIEW_CHECK_RUN_ID'), envValue('CODE_REVIEW_CHECK_RUN_SHA'));
  const status = finishStatus(readStatusFile(outDir), stepOutcomesFrom(process.env), { token, url: runUrl() });
  if (await finishCheck(githubApi(token), repository, acknowledged, status))
    writeLog(`Completed the check run: ${status.title}`);
  else writeLog('No check run to complete.');
}

main().catch((error) => {
  writeFailure(error);
  process.exitCode = 1;
});
