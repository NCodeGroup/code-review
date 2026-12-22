// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

import type { Provider } from './config.ts';

export const providerBilling: Record<Provider, 'usd' | 'premium-requests'> = {
  anthropic: 'usd',
  bedrock: 'usd',
  copilot: 'premium-requests',
};

export function billsInDollars(provider: Provider): boolean {
  return providerBilling[provider] === 'usd';
}

export function formatRunCost(provider: Provider, amount: number, precision: number): string {
  return billsInDollars(provider) ? `$${amount.toFixed(precision)}` : 'Copilot dollar cost unavailable';
}
