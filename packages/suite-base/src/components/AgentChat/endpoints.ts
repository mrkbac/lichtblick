// SPDX-License-Identifier: MPL-2.0

/**
 * A server the user added that speaks the OpenAI chat completions API: OpenAI itself, Ollama,
 * LM Studio, vLLM, llama.cpp and the like. Unlike OpenRouter it tells us nothing about its models,
 * so the user says which model to use and whether it sees images; tool calling is assumed.
 */
export type Endpoint = {
  id: string;
  name: string;
  /** Up to and including the API version, e.g. http://localhost:11434/v1 */
  baseUrl: string;
  /** Sent as a bearer token; local servers usually need none */
  apiKey?: string;
  model: string;
  /** Takes images, so it can look at panel screenshots */
  vision: boolean;
  /** Most tokens one answer may use, thinking included; DEFAULT_MAX_TOKENS when unset */
  maxTokens?: number;
  /** The server's context window in tokens, for the meter and the too-small warning; unknown when unset */
  contextTokens?: number;
};

/** Below this the system prompt, tools and a few results don't fit (Ollama's default is 4096 or less). */
export const MIN_CONTEXT_TOKENS = 32768;

/**
 * Servers pick their own limit when a request names none, and some pick one far too low for an
 * agent (mlx_lm.server: 512), so a thinking model stops before it answers.
 */
export const DEFAULT_MAX_TOKENS = 16384;

/** Starting points for the form; any other OpenAI-compatible server works with "Other". */
export const ENDPOINT_PRESETS = [
  { name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  { name: "Ollama", baseUrl: "http://localhost:11434/v1" },
  { name: "LM Studio", baseUrl: "http://localhost:1234/v1" },
] as const;

/** The endpoints as kept in the app configuration (one JSON string, like the OpenRouter key). */
export function parseEndpoints(json: string | undefined): Endpoint[] {
  if (json == undefined) {
    return [];
  }
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter(
          (e): e is Endpoint =>
            e != undefined &&
            typeof e === "object" &&
            typeof (e as Endpoint).id === "string" &&
            typeof (e as Endpoint).baseUrl === "string" &&
            typeof (e as Endpoint).model === "string",
        )
      : [];
  } catch {
    return [];
  }
}

/** "http://localhost:11434/v1/" → "http://localhost:11434/v1" */
const trimSlash = (url: string) => url.trim().replace(/\/+$/, "");

export function endpointUrl(endpoint: Pick<Endpoint, "baseUrl">, path: string): string {
  return `${trimSlash(endpoint.baseUrl)}${path}`;
}

export function endpointHeaders(endpoint: Pick<Endpoint, "apiKey">): Record<string, string> {
  const key = endpoint.apiKey?.trim();
  return key ? { Authorization: `Bearer ${key}` } : {};
}

/**
 * The answer length limit for a request body. OpenAI's reasoning models refuse `max_tokens` and
 * want `max_completion_tokens`, which Ollama ignores, so only OpenAI gets the new name.
 */
export function endpointMaxTokens(
  endpoint: Pick<Endpoint, "baseUrl" | "maxTokens">,
): { max_tokens: number } | { max_completion_tokens: number } {
  const max = endpoint.maxTokens;
  const limit = max != undefined && Number.isInteger(max) && max > 0 ? max : DEFAULT_MAX_TOKENS;
  let host = "";
  try {
    host = new URL(trimSlash(endpoint.baseUrl)).hostname;
  } catch {
    // An unparsable URL fails on the request itself.
  }
  return host === "api.openai.com" ? { max_completion_tokens: limit } : { max_tokens: limit };
}

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/**
 * Runs on this machine, so prompts stay here: the only servers the no-data-retention filter allows,
 * since nothing tells us what a remote one keeps.
 */
export function isLocalEndpoint(endpoint: Pick<Endpoint, "baseUrl">): boolean {
  try {
    return LOCAL_HOSTS.includes(new URL(trimSlash(endpoint.baseUrl)).hostname);
  } catch {
    return false;
  }
}

/**
 * fetch() only says "Failed to fetch" for a server that's down, a CORS refusal and a blocked
 * plain-HTTP request alike, so name every likely cause, with the fix for the common servers.
 */
export function unreachableMessage(endpoint: Pick<Endpoint, "name" | "baseUrl">): string {
  const origin = window.location.origin;
  let url: URL | undefined;
  try {
    url = new URL(trimSlash(endpoint.baseUrl));
  } catch {
    return `"${endpoint.baseUrl}" isn't a valid URL. It looks like http://localhost:11434/v1.`;
  }
  const local = LOCAL_HOSTS.includes(url.hostname);
  const parts = [
    `Couldn't reach ${endpoint.name} at ${url.origin}. Check that the server is running and allows requests from ${origin} (CORS).`,
  ];
  if (url.port === "11434") {
    parts.push(`For Ollama, start it with OLLAMA_ORIGINS=${origin} set.`);
  } else if (url.port === "1234") {
    parts.push('For LM Studio, turn on "Enable CORS" in its server settings.');
  }
  if (window.location.protocol === "https:" && url.protocol === "http:" && !local) {
    parts.push(
      "This page is HTTPS, so the browser blocks plain-HTTP servers other than localhost: serve it over HTTPS.",
    );
  } else if (local) {
    parts.push("If the browser asks to access devices on your local network, allow it.");
  }
  return parts.join(" ");
}

/** fetch() that turns a network failure into unreachableMessage. An abort stays an abort. */
export async function fetchEndpoint(
  endpoint: Pick<Endpoint, "name" | "baseUrl">,
  url: string,
  init?: RequestInit,
): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error(unreachableMessage(endpoint));
    }
    throw err;
  }
}

/** A readable message for a failed response from a user-added server. */
export async function endpointErrorText(
  endpoint: Pick<Endpoint, "name" | "model">,
  response: Response,
): Promise<string> {
  const { name } = endpoint;
  if (response.status === 401 || response.status === 403) {
    return `${name} rejected the API key (${response.status}). Check the key in the server settings.`;
  }
  if (response.status === 429) {
    return `${name} is limiting requests (429). Try again in a minute.`;
  }
  let message: string | undefined;
  try {
    // OpenAI: { error: { message } }; some servers: { error: "…" } or { message }.
    const body = (await response.json()) as {
      error?: string | { message?: string };
      message?: string;
    };
    message = typeof body.error === "string" ? body.error : (body.error?.message ?? body.message);
  } catch {
    // no JSON body
  }
  if (response.status === 404) {
    // A missing model is a 404 on OpenAI and Ollama; a wrong base URL is one too, without a body.
    if (message != undefined && /model/i.test(message)) {
      return `${name} doesn't have the model "${endpoint.model}": ${message}`;
    }
    return `${name} has nothing at this URL (404). The base URL usually ends in /v1.`;
  }
  return message != undefined ? `${name}: ${message}` : `${name} answered ${response.status}`;
}

/**
 * The models the server offers, from GET {base}/models, which most OpenAI-compatible servers have.
 * Ollama and LM Studio list what is installed; OpenAI lists non-chat models too.
 */
export async function listEndpointModels(
  endpoint: Pick<Endpoint, "name" | "baseUrl" | "apiKey" | "model">,
  signal?: AbortSignal,
): Promise<string[]> {
  const response = await fetchEndpoint(endpoint, endpointUrl(endpoint, "/models"), {
    headers: endpointHeaders(endpoint),
    signal,
  });
  if (!response.ok) {
    throw new Error(await endpointErrorText(endpoint, response));
  }
  const body = (await response.json()) as { data?: { id?: unknown }[] };
  return (body.data ?? [])
    .flatMap((m) => (typeof m.id === "string" ? [m.id] : []))
    .sort((a, b) => a.localeCompare(b));
}
