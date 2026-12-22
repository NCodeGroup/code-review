// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { envValue, required, take } from '../src/env.ts';

test('canonical settings take precedence, including an empty value, while legacy names remain supported', () => {
  const env = { CODE_REVIEW_PROVIDER: 'bedrock' };
  assert.equal(envValue('CODE_REVIEW_PROVIDER', env), 'bedrock');
  assert.equal(envValue('CODE_REVIEW_PROVIDER', { ...env, NCODE_REVIEW_PROVIDER: 'copilot' }), 'copilot');
  assert.equal(envValue('CODE_REVIEW_PROVIDER', { ...env, NCODE_REVIEW_PROVIDER: '' }), '');
  assert.throws(() => required('CODE_REVIEW_PROVIDER', { ...env, NCODE_REVIEW_PROVIDER: '' }));
  assert.equal(envValue('CODE_REVIEW_PROVIDER', { NCODE_REVIEW_PROVIDER: 'copilot' }), 'copilot');
});

test('taking credentials removes both aliases even when the canonical value is empty', () => {
  for (const canonical of ['new', '']) {
    const env: NodeJS.ProcessEnv = {
      NCODE_REVIEW_BEDROCK_API_KEY: canonical,
      CODE_REVIEW_BEDROCK_KEY: 'old',
    };
    assert.equal(take('CODE_REVIEW_BEDROCK_KEY', env), canonical || undefined);
    assert.deepEqual(env, {});
  }
  const env = { CODE_REVIEW_COPILOT_TOKEN: 'old' };
  assert.equal(take('CODE_REVIEW_COPILOT_TOKEN', env), 'old');
  assert.deepEqual(env, {});
});
