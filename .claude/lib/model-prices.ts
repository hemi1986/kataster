/**
 * Built-in list prices – what a report uses for a model the project names no price for.
 *
 * USD per million tokens, the first-party API list prices of the Claude models as published on
 * https://platform.claude.com/docs/en/about-claude/pricing on `PRICES_AS_OF`. They make a report useful out of the
 * box; they are not what a project pays: a subscription is not billed per token, a negotiated rate is lower, and a
 * cloud platform that operates the models itself has a price list of its own. `metrics.prices` in
 * `.claude/project.json` overrides any model, and the report names the models it priced from this list.
 *
 * Not modelled, because an entry does not carry it: fast mode (twice the price), the Batch API (half), US-only
 * inference (1.1x) and the higher prices of Claude Haiku 5.5 for a request whose prompt is over 100,000 tokens.
 *
 * A model that is not in the list has no price – a family name is never enough to guess one. A new model is a new
 * row here; update `PRICES_AS_OF` with it.
 */
import type { Price } from "./metrics.ts";

export const PRICES_AS_OF = "2026-12-14";

/** Providers that bill at these prices: the first-party API, and a harness that names no provider. */
const FIRST_PARTY = new Set(["anthropic"]);

const price = (input: number, cacheWrite: number, cacheWrite1h: number, cacheRead: number, output: number): Price => ({ input, output, cacheRead, cacheWrite, cacheWrite1h });

const FABLE_5_2 = price(8, 10, 16, 0.2, 40);
const FABLE_5_1 = price(10, 12.5, 20, 0.25, 50);
const FABLE_5 = price(10, 12.5, 20, 1, 50);
const OPUS = price(5, 6.25, 10, 0.5, 25);
const OPUS_LEGACY = price(15, 18.75, 30, 1.5, 75);
const SONNET_4 = price(3, 3.75, 6, 0.3, 15);

export const DEFAULT_PRICES: Readonly<Record<string, Price>> = {
  "claude-fable-5-2": FABLE_5_2,
  "claude-mythos-5-2": FABLE_5_2,
  "claude-fable-5-1": FABLE_5_1,
  "claude-mythos-5-1": FABLE_5_1,
  "claude-fable-5": FABLE_5,
  "claude-mythos-5": FABLE_5,
  "claude-opus-5-5": price(4, 5, 8, 0.2, 20),
  "claude-opus-5": OPUS,
  "claude-opus-4-8": OPUS,
  "claude-opus-4-7": OPUS,
  "claude-opus-4-6": OPUS,
  "claude-opus-4-5": OPUS,
  "claude-opus-4-1": OPUS_LEGACY,
  "claude-opus-4": OPUS_LEGACY,
  "claude-sonnet-5-5": price(2, 2.5, 4, 0.1, 10),
  "claude-sonnet-5": price(2, 2.5, 4, 0.2, 10),
  "claude-sonnet-4-6": SONNET_4,
  "claude-sonnet-4-5": SONNET_4,
  "claude-sonnet-4": SONNET_4,
  // Prompts up to 100,000 tokens; a longer prompt costs five times as much and cannot be told apart here.
  "claude-haiku-5-5": price(0.1, 0.125, 0.2, 0.01, 0.5),
  "claude-haiku-4-5": price(1, 1.25, 2, 0.1, 5),
};

/** Models whose built-in price is the lower of two tiers – the report says so when it used one. */
export const TIERED = new Set(["claude-haiku-5-5"]);

/**
 * The model ID as the price list knows it: without a snapshot date (`-20251001`, `@20251101`), a context marker
 * (`[1m]`) or `-latest`. Nothing else is cut – an unknown version stays unknown.
 */
export function canonicalModel(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, "")
    .replace(/[-@]\d{8}$/, "")
    .replace(/-latest$/, "");
}

/** The built-in price of a model, or null: for a model outside the list, and for a provider with prices of its own. */
export function defaultPrice(model: string | null, provider: string | null): Price | null {
  if (!model) return null;
  if (provider && !FIRST_PARTY.has(provider.toLowerCase())) return null;
  return DEFAULT_PRICES[canonicalModel(model)] ?? null;
}
