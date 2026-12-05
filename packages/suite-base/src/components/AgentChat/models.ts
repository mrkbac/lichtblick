// SPDX-License-Identifier: MPL-2.0

import { API } from "./openrouter";

/** A model the agent can use: one that OpenRouter says supports tool calls. */
export type ModelInfo = {
  id: string;
  name: string;
  provider: string;
  free: boolean;
  /** US$ per million tokens */
  inputPerM: number;
  outputPerM: number;
  contextLength: number;
  /** Takes images, so it can look at panel screenshots */
  vision: boolean;
  /** Has a provider with zero data retention that can call tools */
  zdr: boolean;
  /** Unix seconds */
  created: number;
};

type ApiModel = {
  id: string;
  name: string;
  created: number;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
  supported_parameters?: string[];
  architecture?: { input_modalities?: string[] };
};

/**
 * Best free tool users first; the rest of the recommended list is found by family. In our tests
 * Ultra answered every question right; Lightning is 2-4x faster but missed details on a rerun.
 * Gemma's free pool is often rate-limited upstream, so it isn't here.
 */
const PREFERRED_FREE = [
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "nvidia/nemotron-3.5-lightning:free",
];

/**
 * Families whose newest model is recommended, so the list never names a retired model. The cheap
 * tiers (Haiku, Luna, Flash) build a whole layout for a few cents.
 */
const RECOMMENDED_FAMILIES = [
  /^anthropic\/claude-sonnet/,
  /^anthropic\/claude-haiku/,
  /^openai\/gpt-/,
  /^openai\/gpt-[\d.]+-luna$/,
  /^google\/gemini-/,
  /^google\/gemini-.*flash/,
  /^deepseek\//,
  /^x-ai\/grok-/,
];

const perM = (price: string | undefined) => Number(price ?? 0) * 1e6;

export function toModelInfo(m: ApiModel, zdr = new Set<string>()): ModelInfo {
  const inputPerM = perM(m.pricing?.prompt);
  const outputPerM = perM(m.pricing?.completion);
  const colon = m.name.indexOf(": ");
  return {
    id: m.id,
    name: colon === -1 ? m.name : m.name.slice(colon + 2),
    provider: colon === -1 ? m.id.split("/")[0]! : m.name.slice(0, colon),
    free: inputPerM === 0 && outputPerM === 0,
    inputPerM,
    outputPerM,
    contextLength: m.context_length ?? 0,
    vision: m.architecture?.input_modalities?.includes("image") === true,
    zdr: zdr.has(m.id),
    created: m.created,
  };
}

/**
 * Models that can call tools, without the :batch/:tee/… variants that make no sense in a chat
 * (only :free stays). Needs no key.
 */
export async function listToolModels(): Promise<ModelInfo[]> {
  const [models, zdrEndpoints] = await Promise.all([
    getData<ApiModel>(`${API}/models?supported_parameters=tools`),
    // Every endpoint whose provider keeps no prompts, for accounts that allow only those.
    // Optional: without it the list still loads, just with no model marked as keeping no data.
    getData<{ model_id: string; supported_parameters?: string[] }>(`${API}/endpoints/zdr`).catch(
      () => [],
    ),
  ]);
  const zdr = new Set(
    zdrEndpoints
      .filter((e) => e.supported_parameters?.includes("tools") === true)
      .map((e) => e.model_id),
  );
  return models
    .filter((m) => m.supported_parameters?.includes("tools") === true)
    .filter((m) => !m.id.includes(":") || m.id.endsWith(":free"))
    .map((m) => toModelInfo(m, zdr));
}

async function getData<T>(url: string): Promise<T[]> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Couldn't load the model list (${response.status})`);
  }
  return ((await response.json()) as { data: T[] }).data;
}

/** A short list to start from: the best free models and the newest of each major family. */
export function recommendedModels(models: ModelInfo[]): ModelInfo[] {
  const free = PREFERRED_FREE.flatMap((id) => models.filter((m) => m.id === id));
  const newest = RECOMMENDED_FAMILIES.flatMap((family) => {
    const matches = models.filter((m) => family.test(m.id) && !m.free);
    const best = matches.sort((a, b) => b.created - a.created)[0];
    return best ? [best] : [];
  });
  return [...new Set([...free, ...newest])];
}

/** The model to use when none is chosen yet: a free one, so nothing costs money unasked. */
export function defaultModel(models: ModelInfo[]): ModelInfo | undefined {
  return recommendedModels(models).find((m) => m.free) ?? models.find((m) => m.free) ?? models[0];
}

/** 3, 0.15, 1.25 */
const dollars = (n: number) => String(Number(n.toFixed(2)));

/** "$3 / $15": US$ per million tokens in / out */
export function formatPrice(model: ModelInfo): string {
  return `$${dollars(model.inputPerM)} / $${dollars(model.outputPerM)}`;
}

/** "128K" or "1M" tokens of context */
export function formatContext(tokens: number): string {
  return tokens >= 1e6 ? `${Math.round(tokens / 1e5) / 10}M` : `${Math.round(tokens / 1e3)}K`;
}
