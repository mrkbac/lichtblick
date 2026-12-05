// SPDX-License-Identifier: MPL-2.0

import {
  Immutable,
  SettingsTree,
  SettingsTreeField,
  SettingsTreeNode,
  SettingsTreeNodeActionItem,
  SettingsTreeNodes,
} from "@lichtblick/suite";

/*
 * The agent changes panels the way the settings sidebar does: through the settings tree each panel
 * publishes, whose rows carry their value types and whose handler is the panel's own. So every
 * panel, including ones added later, can be changed and checked without knowing its config format.
 */

/** How long a change waits for the panel to redraw its settings */
const SETTLE_MS = 1_500;
const POLL_MS = 50;

/** A settings row: a node, a field of one, or a node's eye toggle (`[...node, "visible"]`) */
export type SettingsRow =
  | { kind: "node"; node: Immutable<SettingsTreeNode> }
  | { kind: "field"; field: Immutable<SettingsTreeField> }
  | { kind: "visible"; node: Immutable<SettingsTreeNode> };

export function settingsRow(
  nodes: Immutable<SettingsTreeNodes>,
  path: readonly string[],
): SettingsRow | undefined {
  const [key, ...rest] = path;
  const node = key != undefined ? nodes[key] : undefined;
  if (node == undefined) {
    return undefined;
  }
  if (rest.length === 0) {
    return { kind: "node", node };
  }
  if (rest.length === 1) {
    const field = node.fields?.[rest[0]!];
    if (field != undefined) {
      return { kind: "field", field };
    }
    if (rest[0] === "visible" && node.visible != undefined && node.children?.visible == undefined) {
      return { kind: "visible", node };
    }
  }
  return settingsRow(node.children ?? {}, rest);
}

/** The buttons of a node, e.g. "Add grid" on a 3D panel's custom layers */
export function nodeActions(
  node: Immutable<SettingsTreeNode>,
): Immutable<SettingsTreeNodeActionItem>[] {
  return (node.actions ?? []).filter(
    (action): action is Immutable<SettingsTreeNodeActionItem> => action.type === "action",
  );
}

type Option = { label: string; value: unknown };

function fieldOptions(field: Immutable<SettingsTreeField>): Option[] {
  if (field.input !== "select" && field.input !== "toggle") {
    return [];
  }
  return (field.options as readonly unknown[]).map((option) =>
    option != undefined && typeof option === "object"
      ? (option as Option)
      : { label: String(option), value: option },
  );
}

const range = (min: number | undefined, max: number | undefined) =>
  min == undefined && max == undefined ? "" : ` ${min ?? "…"} to ${max ?? "…"}`;

/** What a field takes, for the model: "number 0 to 1", "one of "a", "b"", "[x, y, z] numbers" */
export function fieldType(field: Immutable<SettingsTreeField>): string {
  switch (field.input) {
    case "boolean":
      return "true or false";
    case "number":
    case "slider":
      return `number${range(field.min, field.max)}`;
    case "vec2":
    case "vec3": {
      const labels = field.labels ?? (field.input === "vec2" ? ["x", "y"] : ["x", "y", "z"]);
      return `[${labels.join(", ")}] numbers${range(field.min, field.max)}`;
    }
    case "rgb":
      return 'color "#rrggbb"';
    case "rgba":
      return 'color "#rrggbbaa"';
    case "gradient":
      return '["#rrggbb", "#rrggbb"] colors';
    case "messagepath":
      return "message path";
    case "legendcontrols":
      return "not settable";
    case "select":
    case "toggle": {
      const values = fieldOptions(field).flatMap((option) =>
        option.value == undefined ? [] : [JSON.stringify(option.value)],
      );
      return `one of ${values.join(", ")}`;
    }
    default:
      return "text";
  }
}

const COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$|^(?:rgba?|hsla?)\(.+\)$/i;

function isNumberIn(value: unknown, min?: number, max?: number): boolean {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    (min == undefined || value >= min) &&
    (max == undefined || value <= max)
  );
}

function fits(field: Immutable<SettingsTreeField>, value: unknown): boolean {
  switch (field.input) {
    case "boolean":
      return typeof value === "boolean";
    case "number":
    case "slider":
      return isNumberIn(value, field.min, field.max);
    case "vec2":
    case "vec3":
      return (
        Array.isArray(value) &&
        value.length === (field.input === "vec2" ? 2 : 3) &&
        value.every((n) => n == undefined || isNumberIn(n, field.min, field.max))
      );
    case "rgb":
    case "rgba":
      return typeof value === "string" && COLOR.test(value);
    case "gradient":
      return (
        Array.isArray(value) &&
        value.length === 2 &&
        value.every((c) => typeof c === "string" && COLOR.test(c))
      );
    case "select":
    case "toggle": {
      const allowed = fieldOptions(field).map((option) => option.value);
      const values = field.input === "select" && Array.isArray(value) ? value : [value];
      return values.every((v) => allowed.includes(v));
    }
    case "legendcontrols":
      return false;
    default:
      return typeof value === "string";
  }
}

/** Why `value` can't go into the field, or undefined when it can. `null` clears a field. */
export function settingValueError(
  field: Immutable<SettingsTreeField>,
  value: unknown,
): string | undefined {
  if (field.readonly === true || field.disabled === true || field.input === "legendcontrols") {
    return "can't be changed";
  }
  if (value == null && field.input !== "boolean") {
    return undefined;
  }
  return fits(field, value) ? undefined : `takes ${fieldType(field)}, not ${JSON.stringify(value)}`;
}

type Kind = "array" | "object" | "number" | "string" | "boolean";

function kindOf(value: unknown): Kind | undefined {
  if (value == undefined) {
    return undefined;
  }
  if (Array.isArray(value)) {
    return "array";
  }
  const kind = typeof value;
  return kind === "object" || kind === "number" || kind === "string" || kind === "boolean"
    ? kind
    : undefined;
}

/** A config value's kind for the model: "number", "object", "array of object", "unset" */
export function kindLabel(value: unknown): string {
  const kind = kindOf(value);
  if (kind === "array") {
    const item = kindOf((value as unknown[])[0]);
    return item ? `array of ${item}` : "array";
  }
  return kind ?? "unset";
}

/**
 * Checks new config values against the panel's current config, which holds its defaults once it
 * has loaded: values must be of the same kinds as the current ones, in nested objects too. Array
 * items aren't checked here: a Tab panel's tabs are checked by update_panel_config. `adds` is
 * whether the change brings top-level keys the config lacks, which only the panel itself can say
 * it understood, by showing them in its settings. New keys deeper down are not counted: entries of
 * a known key (a topic not yet loaded, an optional key of a tab) are the panel's own business, and
 * many panels draw them only once data arrives.
 */
export function checkConfigChange(
  current: Readonly<Record<string, unknown>>,
  change: Readonly<Record<string, unknown>>,
  alwaysAllowed: readonly string[],
): { errors: string[]; adds: boolean } {
  const errors: string[] = [];
  const compare = (path: string, before: unknown, after: unknown): void => {
    const was = kindOf(before);
    const is = kindOf(after);
    if (was == undefined || is == undefined) {
      return;
    }
    if (was !== is) {
      errors.push(
        `${path} is a ${was} like ${JSON.stringify(before)}, not ${JSON.stringify(after)}`,
      );
      return;
    }
    if (is === "object") {
      const old = before as Record<string, unknown>;
      for (const [key, value] of Object.entries(after as Record<string, unknown>)) {
        compare(`${path}.${key}`, old[key], value);
      }
    }
  };
  let adds = false;
  for (const [key, value] of Object.entries(change)) {
    if (alwaysAllowed.includes(key)) {
      continue;
    }
    if (key in current) {
      compare(key, current[key], value);
    } else {
      adds = true;
    }
  }
  return { errors, adds };
}

/** Waits until the panel redraws its settings after a change, or SETTLE_MS passes */
export async function settledTree(
  getTree: () => Immutable<SettingsTree> | undefined,
  before: Immutable<SettingsTree> | undefined,
  signal?: AbortSignal,
): Promise<Immutable<SettingsTree> | undefined> {
  const deadline = Date.now() + SETTLE_MS;
  while (getTree() === before && Date.now() < deadline && signal?.aborted !== true) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return getTree();
}
