// SPDX-License-Identifier: MPL-2.0

/** App configuration keys the agent keeps, shared by the chat and the app settings. */

export const MODEL_SETTING = "agent.model";
export const ZDR_SETTING = "agent.zeroDataRetentionOnly";
/** The user's OpenRouter key, kept so a reload stays logged in; logging out deletes it. */
export const KEY_SETTING = "agent.openRouterKey";
/** The user's own servers as JSON, their keys included, kept like the OpenRouter key */
export const ENDPOINTS_SETTING = "agent.endpoints";
/** The id of the server in use; unset means OpenRouter */
export const ENDPOINT_SETTING = "agent.endpoint";
/** Questions the user saved, as a JSON list of strings, offered in every new chat */
export const PROMPTS_SETTING = "agent.prompts";
/** The user's own instructions, sent with every question after the fixed system prompt */
export const INSTRUCTIONS_SETTING = "agent.instructions";
/** Whether a long answer that finishes while the browser tab is hidden shows a notification */
export const NOTIFY_SETTING = "agent.notifyWhenDone";
/** Tools the user chose to always allow, as a JSON list of tool names: they run without a card */
export const ALWAYS_ALLOW_SETTING = "agent.alwaysAllow";

/** A JSON list of strings, like the saved questions; anything else in the setting is dropped. */
export function parseStringList(json: string | undefined): string[] {
  try {
    const parsed = JSON.parse(json ?? "[]") as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((prompt): prompt is string => typeof prompt === "string")
      : [];
  } catch {
    return [];
  }
}
