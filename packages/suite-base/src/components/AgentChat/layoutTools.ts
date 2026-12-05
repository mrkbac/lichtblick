// SPDX-License-Identifier: MPL-2.0

import { add, fromSec, subtract, toSec } from "@foxglove/rostime";
import i18next from "i18next";

import { parseMessagePath } from "@lichtblick/message-path";
import { Immutable, SettingsTree, SettingsTreeAction, SettingsTreeNodes } from "@lichtblick/suite";
import { MessagePipelineContext } from "@lichtblick/suite-base/components/MessagePipeline";
import { docSections } from "@lichtblick/suite-base/components/PanelDocs/PanelDocs";
import { DraggedMessagePath } from "@lichtblick/suite-base/components/PanelExtensionAdapter";
import {
  getDefaultPanelType,
  getOpenInPanels,
  loadOpenInSchemas,
} from "@lichtblick/suite-base/components/TopicList/useOpenMessagePathsInPanel";
import { trustApprovedScriptEdit } from "@lichtblick/suite-base/components/useTrustedUserScripts";
import { CurrentLayoutActions } from "@lichtblick/suite-base/context/CurrentLayoutContext";
import { LayoutData } from "@lichtblick/suite-base/context/CurrentLayoutContext/actions";
import { PanelCatalog, PanelInfo } from "@lichtblick/suite-base/context/PanelCatalogContext";
import { Diagnostic } from "@lichtblick/suite-base/players/UserScriptPlayer/types";
import {
  clearPanelDrop,
  dropOnFirstAcceptingPanel,
  queuePanelDrop,
} from "@lichtblick/suite-base/services/messagePathDragging/panelDropRegistry";
import { LayoutDropPosition, LayoutNode } from "@lichtblick/suite-base/types/layouts";
import { PanelConfig } from "@lichtblick/suite-base/types/panels";
import { DEFAULT_STUDIO_SCRIPT_PREFIX } from "@lichtblick/suite-base/util/constants";
import {
  getPanelIdForType,
  getPanelTypeFromId,
  PANEL_TITLE_CONFIG_KEY,
} from "@lichtblick/suite-base/util/layout";
import { getPanelIds } from "@lichtblick/suite-base/util/layoutTree";
import { randomUUID } from "@lichtblick/suite-base/util/randomUUID";
import {
  findLayoutTree,
  getAllPanelIds,
  getTabs,
  isContainerPanel,
} from "@lichtblick/suite-base/util/tabLayout";

import { useClipPanels } from "./ClipPanels";
import { capturePanel, recordClip as recordClipVideo } from "./capturePanel";
import {
  CLIP_ARRANGEMENTS,
  CLIP_FORMAT_NAMES,
  CLIP_FORMATS,
  ClipPanel,
  ClipRequest,
  defaultArrangement,
  maxPanels,
  parseClipRequest,
} from "./clipLayout";
import { clipReport, configPaths, tallyMessages } from "./clipReport";
import {
  checkConfigChange,
  kindLabel,
  fieldType,
  nodeActions,
  settingsRow,
  settingValueError,
  settledTree,
} from "./settingsTools";
import {
  AgentTool,
  capText,
  compact,
  isCompacted,
  numberArg,
  objectArg,
  optionalString,
  stringArg,
  stringList,
  parseJsonText,
} from "./tools";

export type LayoutToolDeps = {
  actions: CurrentLayoutActions;
  panelCatalog: PanelCatalog;
  getPipeline: () => MessagePipelineContext;
  /** Calls `fn` on every change of the pipeline's state until the returned function is called */
  subscribePipeline: (fn: (state: MessagePipelineContext) => void) => () => void;
  /** Compile errors and warnings of a user script, once the script player has compiled it */
  getScriptDiagnostics: (scriptId: string) => readonly Diagnostic[] | undefined;
  /** The model takes images: offer screenshots of panels */
  vision: boolean;
  /** The settings a panel shows in its sidebar, once the panel has drawn them */
  getSettingsTree: (panelId: string) => Immutable<SettingsTree> | undefined;
  /** Select the panel, open its settings and point at the row at `path` */
  showSetting: (panelId: string, path: readonly string[]) => void;
};

/** Longest clip record_clip takes: enough to show a motion, small enough to share. */
const MAX_CLIP_S = 30;
const DEFAULT_CLIP_S = 5;
/** How long record_clip waits for the panels made for it to load */
const CLIP_PANELS_WAIT_MS = 10_000;

/** How long write_user_script waits for the script to compile before answering */
const COMPILE_WAIT_MS = 5_000;

const POSITIONS: LayoutDropPosition[] = ["left", "right", "top", "bottom", "center"];
const PANEL_ID_SCHEMA = {
  type: "string",
  description: "Panel id from get_layout, e.g. Plot!a1b2",
} as const;
/** Where a panel goes: shared by the tools that add or move one. */
const placementSchema = {
  next_to: { type: "string", description: "Panel id to place it next to" },
  position: {
    type: "string",
    enum: POSITIONS,
    description:
      'Where it goes relative to next_to, else to the tab or the whole layout; default "right". "center" stacks it with next_to.',
  },
  tab_id: {
    type: "string",
    description: "A Tab panel to put it into, when not next_to a panel",
  },
  tab_index: {
    type: "integer",
    description:
      "With tab_id: which tab, from 0; default the shown one. One past the last adds a tab.",
  },
};
/** A panel's name in its toolbar; without one, panels of a type all read e.g. "Plot". */
const titleSchema = {
  title: {
    type: "string",
    description: 'Short name shown in the panel\'s toolbar, e.g. "Speed & acceleration"',
  },
};

function isLayoutNode(value: unknown): value is LayoutNode {
  if (value == undefined || typeof value !== "object") {
    return false;
  }
  const node = value as Record<string, unknown>;
  if (Array.isArray(node.panels)) {
    return node.panels.length > 0 && node.panels.every((id) => typeof id === "string");
  }
  return (
    (node.direction === "row" || node.direction === "column") &&
    Array.isArray(node.children) &&
    node.children.length > 0 &&
    node.children.every(isLayoutNode)
  );
}

/** Rearranging tools take exactly the panels there are: add, move and close have their own. */
function checkSamePanels(
  before: readonly (LayoutNode | undefined)[],
  after: readonly (LayoutNode | undefined)[],
  what: string,
): void {
  const ids = (trees: readonly (LayoutNode | undefined)[]) =>
    trees.flatMap((tree) => getPanelIds(tree)).sort();
  const was = ids(before);
  if (JSON.stringify(was) !== JSON.stringify(ids(after))) {
    throw new Error(
      `${what} must hold exactly these panels: ${was.join(", ") || "none"}. Add, move and close panels with their own tools.`,
    );
  }
}

/** How to build tabs, for the tools an agent reaches for when it wants them. */
const TABS_HELP =
  'Tabs: a Tab panel\'s config is {"activeTabIdx": n, "tabs": [{"title", "layout"?}]}, each layout a tree like arrange_layout\'s. To build tabs, add_panel a Tab panel with just the tab titles, then put panels in with tab_id and tab_index on open_in_panel, add_panel or move_panel. Each panel id is in one place only: move panels, don\'t list them in a second place.';

/** Where an agent turns when a raw config edit is refused */
const SETTINGS_HINT =
  "get_panel_settings lists what the panel takes: change values with change_settings, add things (layers, series) with run_setting_action and its buttons.";

/**
 * One line per settings row: its key path (what show_setting takes), its labels, and for fields
 * the current value and help. Hidden nodes are marked: the user turns them on with their eye icon.
 */

export function settingsTreeLines(
  nodes: Immutable<SettingsTreeNodes>,
  keys: readonly string[] = [],
  labels: readonly string[] = [],
): string[] {
  return Object.entries(nodes).flatMap(([key, node]) => {
    if (node == undefined) {
      return [];
    }
    const path = [...keys, key];
    const nodeLabels = node.label != undefined ? [...labels, node.label] : labels;
    const hidden = node.visible === false ? " (hidden)" : "";
    const lines = [`${JSON.stringify(path)} ${nodeLabels.join(" › ")}${hidden}`];
    if (node.visible != undefined) {
      lines.push(`${JSON.stringify([...path, "visible"])} shown = ${node.visible} (true or false)`);
    }
    const buttons = nodeActions(node).map((action) => `"${action.id}" (${action.label})`);
    if (buttons.length > 0) {
      lines.push(`${JSON.stringify(path)} buttons: ${buttons.join(", ")}`);
    }
    for (const [fieldKey, field] of Object.entries(node.fields ?? {})) {
      if (field != undefined) {
        const value = JSON.stringify(compact(field.value)) ?? "unset";
        const fieldHelp = field.help != undefined ? `: ${field.help}` : "";
        const fieldLabels = [...nodeLabels, field.label].join(" › ");
        lines.push(
          `${JSON.stringify([...path, fieldKey])} ${fieldLabels} = ${value} (${fieldType(field)})${fieldHelp}`,
        );
      }
    }
    return [...lines, ...settingsTreeLines(node.children ?? {}, path, nodeLabels)];
  });
}

/** Waits until the panels are in the page: panels load their code before they first draw. */
async function panelsOnScreen(ids: readonly string[], signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + CLIP_PANELS_WAIT_MS;
  while (
    !ids.every((id) => document.querySelector(`[data-panel-id="${CSS.escape(id)}"]`) != undefined)
  ) {
    if (signal.aborted) {
      throw new Error("Recording stopped");
    }
    if (Date.now() > deadline) {
      throw new Error("The panels made for the clip didn't load");
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Edit the open layout and its user scripts. Every edit is a step in the layout's undo history. */
export function createLayoutTools(deps: LayoutToolDeps): AgentTool[] {
  const { actions, panelCatalog } = deps;

  const layoutData = (): LayoutData => {
    const data = actions.getCurrentLayoutState().selectedLayout?.data;
    if (!data) {
      throw new Error("No layout is open");
    }
    return data;
  };
  /**
   * A panel can be in one place only: the same id twice breaks the layout. Throws when the layout
   * with `config` as panel `id`'s config would hold an id twice that it holds once now, with how to
   * move panels instead. Ids already twice (an older damaged layout) don't block other changes.
   */
  const checkPanelsOnce = (id: string, config: PanelConfig): void => {
    const data = layoutData();
    const before = getAllPanelIds(data);
    const ids = before.includes(id)
      ? getAllPanelIds({ ...data, configById: { ...data.configById, [id]: config } })
      : [...before, ...getTabs(config).flatMap((tab) => getPanelIds(tab.layout ?? undefined))];
    const twiceAlready = new Set(before.filter((panel, i) => before.indexOf(panel) !== i));
    const twice = [
      ...new Set(ids.filter((panel, i) => ids.indexOf(panel) !== i && !twiceAlready.has(panel))),
    ];
    if (twice.length > 0) {
      throw new Error(
        `Each panel can be in one place only, and ${twice.join(", ")} would be in two. ${TABS_HELP}`,
      );
    }
  };

  /**
   * New tabs for a Tab or Stack panel must be valid trees of the panels it holds now: getTabs drops
   * a layout it can't read, and with it the panels, which the next save then deletes.
   */
  const checkTabs = (current: PanelConfig, tabs: unknown): void => {
    const invalid = `Not changed: a tab's layout is not a valid tree. ${TABS_HELP}`;
    if (!Array.isArray(tabs)) {
      throw new Error(invalid);
    }
    const layouts = tabs.map((tab: unknown) =>
      typeof tab === "object" && tab != undefined ? (tab as Record<string, unknown>).layout : false,
    );
    if (!layouts.every((layout) => layout == undefined || isLayoutNode(layout))) {
      throw new Error(invalid);
    }
    checkSamePanels(
      getTabs(current).map((tab) => tab.layout),
      layouts as (LayoutNode | undefined)[],
      "The tabs",
    );
  };

  /**
   * A panel id as the model wrote it: whole (`Plot!a1b2`), or just the part after the `!`, which
   * models drop the type from. Undefined when no panel or more than one matches.
   */
  const findPanelId = (written: string, data = layoutData()): string | undefined => {
    const ids = getAllPanelIds(data);
    if (ids.includes(written)) {
      return written;
    }
    const matches = ids.filter((id) => id.endsWith(`!${written}`));
    return matches.length === 1 ? matches[0] : undefined;
  };
  const panelTitle = (written: string, data = layoutData()): string => {
    const id = findPanelId(written, data) ?? written;
    const custom = data.configById[id]?.[PANEL_TITLE_CONFIG_KEY];
    const type = getPanelTypeFromId(id);
    return typeof custom === "string" && custom !== ""
      ? custom
      : (panelCatalog.getPanelByType(type)?.title ?? type);
  };
  const panelArg = (input: Record<string, unknown>, key: string): string => {
    const written = stringArg(input, key);
    const id = findPanelId(written);
    if (id == undefined) {
      throw new Error(`No panel ${written} in the layout. get_layout lists the panel ids.`);
    }
    return id;
  };
  /**
   * open_in_panel's input. A Tab or Stack panel shows no paths itself, so as panel_id it means a
   * new panel inside it, as tab_id would.
   */
  const openInInput = (input: Record<string, unknown>): Record<string, unknown> => {
    const written = optionalString(input, "panel_id");
    const id = written == undefined ? undefined : findPanelId(written);
    return id != undefined && isContainerPanel(id) && input.tab_id == undefined
      ? { ...input, panel_id: undefined, tab_id: id }
      : input;
  };
  /** The `title` input as a panel config; long ones are cut to fit the toolbar. */
  const titleConfig = (input: Record<string, unknown>): PanelConfig | undefined => {
    const title = optionalString(input, "title")?.trim().slice(0, 60);
    return title ? { [PANEL_TITLE_CONFIG_KEY]: title } : undefined;
  };
  /** `moving`: the panel being moved, which can't go next to or into itself. */
  const placement = (input: Record<string, unknown>, moving?: string) => {
    const position = optionalString(input, "position") as LayoutDropPosition | undefined;
    if (position != undefined && !POSITIONS.includes(position)) {
      throw new Error(`position must be one of ${POSITIONS.join(", ")}`);
    }
    const nextTo = input.next_to == undefined ? undefined : panelArg(input, "next_to");
    const tabId = input.tab_id == undefined ? undefined : panelArg(input, "tab_id");
    if (tabId != undefined && !isContainerPanel(tabId)) {
      throw new Error(`${tabId} is not a Tab or Stack panel`);
    }
    if (moving != undefined && (nextTo === moving || tabId === moving)) {
      throw new Error(`${moving} can't go next to or into itself`);
    }
    // The reducer ignores a Tab or Stack panel moved into its own tabs; say so instead.
    const into = nextTo ?? tabId;
    if (
      moving != undefined &&
      into != undefined &&
      findLayoutTree(layoutData(), into)?.location.ancestors.includes(moving) === true
    ) {
      throw new Error(`${into} is inside ${moving}, which can't go into itself`);
    }
    const tabIndex = input.tab_index as number | undefined;
    if (tabIndex != undefined) {
      if (tabId == undefined) {
        throw new Error("tab_index needs tab_id");
      }
      const count = getTabs(layoutData().configById[tabId]).length;
      if (!Number.isInteger(tabIndex) || tabIndex < 0 || tabIndex > count) {
        throw new Error(`tab_index must be 0 to ${count}`);
      }
    }
    return { position: position ?? "right", targetPanelId: nextTo, tabId, tabIndex };
  };
  const typeArg = (input: Record<string, unknown>): string =>
    checkedType(stringArg(input, "panel_type"));
  const checkedType = (type: string): string => {
    const panel = panelCatalog.getPanelByType(type);
    if (!panel || panel.hidden === true) {
      throw new Error(`Unknown panel type ${type}. get_panel_types lists them.`);
    }
    return type;
  };
  const draggedPaths = (paths: readonly string[]): DraggedMessagePath[] => {
    const topics = deps.getPipeline().sortedTopics;
    return paths.map((path) => {
      const parsed = parseMessagePath(path);
      const topic = topics.find((candidate) => candidate.name === parsed?.topicName);
      if (parsed && !topic) {
        // Models write fields like topic levels: /odom/twist instead of /odom.twist.
        const prefix = topics
          .filter((candidate) => parsed.topicName.startsWith(`${candidate.name}/`))
          .sort((a, b) => b.name.length - a.name.length)[0];
        if (prefix) {
          const fields = parsed.topicName.slice(prefix.name.length + 1).replaceAll("/", ".");
          throw new Error(
            `${path} is not a topic. Fields follow the topic after a dot, not a slash: ${prefix.name}.${fields}`,
          );
        }
      }
      if (!parsed || !topic) {
        throw new Error(`${path} is not a message path on a topic of this recording`);
      }
      const isTopic = parsed.messagePath.length === 0;
      return {
        path,
        rootSchemaName: topic.schemaName,
        isTopic,
        isLeaf: !isTopic,
        topicName: topic.name,
      };
    });
  };
  const typeTitle = (type: string | undefined) =>
    type == undefined ? "panel" : (panelCatalog.getPanelByType(type)?.title ?? type);
  /**
   * A new panel showing `paths`, the way dropping them on a panel sets it up: its id, its config,
   * and the paths to drop on it once it has loaded (panels without an openIn config take them as
   * a drop). Of `panelType`, else the best type for the paths.
   */
  const newPanel = async ({
    paths: written,
    panelType,
    title,
  }: Exclude<ClipPanel, { panelId: string }>) => {
    const paths = draggedPaths(written);
    const panels = panelCatalog.getPanels();
    const type =
      panelType != undefined
        ? checkedType(panelType)
        : getDefaultPanelType(getOpenInPanels(panels, await loadOpenInSchemas(panels), paths));
    const openIn = panelCatalog.getPanelByType(type)?.openIn;
    const whole = paths.find((p) => p.isTopic);
    if (openIn?.kind === "field" && whole) {
      throw new Error(
        `A ${typeTitle(type)} panel shows a field, not a whole message: name one, e.g. ${whole.path}.value (get_schema lists the fields).`,
      );
    }
    const shown = openIn?.multiple === true ? paths : paths.slice(0, 1);
    const titled = titleConfig({ title });
    return {
      id: getPanelIdForType(type),
      type,
      config: openIn?.config
        ? { ...openIn.config(shown.map((p) => p.topicName)), ...titled }
        : titled,
      drop: openIn?.config ? undefined : shown,
      notShown: paths.length - shown.length,
    };
  };

  const getLayout: AgentTool = {
    name: "get_layout",
    description:
      "The open layout: its tree of panel ids, each panel's type, title and config, the global variables and the user scripts. Read it once before changing the layout; the tools that add panels return their ids.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async () => {
      const data = layoutData();
      const scripts = Object.entries(data.userNodes ?? {}).map(([id, script]) => ({
        id,
        name: script.name,
      }));
      return capText(
        JSON.stringify({
          layout: data.layout,
          panels: getAllPanelIds(data).map((id) => ({
            id,
            type: getPanelTypeFromId(id),
            title: panelTitle(id, data),
            config: compact(data.configById[id] ?? {}),
          })),
          globalVariables: compact(data.globalVariables),
          userScripts: scripts,
        }) ?? "",
        "read one panel with get_panel_settings",
      );
    },
  };

  const getPanelTypes: AgentTool = {
    name: "get_panel_types",
    description:
      "The panel types that can be added, with what each shows and which message paths it accepts.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async () =>
      panelCatalog
        .getPanels()
        .filter((panel) => panel.hidden !== true)
        .map((panel) => {
          const kind = panel.openIn?.kind;
          const what = kind === "path" ? "any message path" : `${kind}s`;
          const several = panel.openIn?.multiple === true ? ", several at once" : "";
          const accepts = kind == undefined ? "" : ` Accepts ${what}${several}.`;
          return `${panel.type}: ${panel.title}. ${panel.description ?? ""}${accepts}`;
        })
        .join("\n"),
  };

  const openInPanel: AgentTool = {
    name: "open_in_panel",
    description:
      "Show topics or fields in a panel, the way dropping them on a panel does: the best way to plot a field or view a topic, because the panel sets itself up. Without panel_id it opens a new panel (of panel_type, else the best type for the paths) and returns its id. Call it once per panel, all in one round.",
    inputSchema: {
      type: "object",
      properties: {
        paths: {
          type: "array",
          items: { type: "string" },
          description: 'Topics or message paths, e.g. ["/odom.twist.twist.linear.x"]',
        },
        panel_id: { type: "string", description: "An existing panel to add the paths to" },
        panel_type: { type: "string", description: "Type of the new panel, e.g. Plot" },
        ...titleSchema,
        ...placementSchema,
      },
      required: ["paths"],
      additionalProperties: false,
    },
    confirm: (written) => {
      const input = openInInput(written);
      const paths = stringList(input, "paths").join(", ");
      const target = optionalString(input, "panel_id");
      const tab = optionalString(input, "tab_id");
      const into = tab == undefined ? "" : ` in ${panelTitle(tab)}`;
      return {
        summary:
          target != undefined
            ? `Show ${paths} in ${panelTitle(target)}`
            : `Open ${paths} in a new ${typeTitle(optionalString(input, "panel_type"))}${into}`,
      };
    },
    run: async (written) => {
      const input = openInInput(written);
      if (input.panel_id != undefined) {
        const paths = draggedPaths(stringList(input, "paths"));
        const title = titleConfig(input);
        const id = panelArg(input, "panel_id");
        if (dropOnFirstAcceptingPanel([id], paths) == undefined) {
          throw new Error(`${panelTitle(id)} can't show these paths`);
        }
        if (title) {
          actions.savePanelConfigs({ configs: [{ id, config: title }] });
        }
        return `Added them to ${id}.`;
      }
      const { id, type, config, drop, notShown } = await newPanel({
        paths: stringList(input, "paths"),
        panelType: optionalString(input, "panel_type"),
        title: optionalString(input, "title"),
      });
      actions.addPanel({ id, config, ...placement(input) });
      if (drop) {
        queuePanelDrop(id, drop);
      }
      const note = notShown > 0 ? ` It shows one path at a time; ${notShown} not added.` : "";
      return `Opened a ${typeTitle(type)} panel ${id}.${note}`;
    },
  };

  const addPanel: AgentTool = {
    name: "add_panel",
    description:
      "Add a panel of a type, optionally with config, and return its id. Only for panels that show no topic, and Tab panels: to show topics or fields use open_in_panel, which creates its own panel. Its full config, defaults filled in, shows in get_layout once it has loaded.",
    inputSchema: {
      type: "object",
      properties: {
        panel_type: { type: "string", description: "A type from get_panel_types, e.g. Plot" },
        config: { type: "object", description: "Initial config, merged over the defaults" },
        ...titleSchema,
        ...placementSchema,
      },
      required: ["panel_type"],
      additionalProperties: false,
    },
    confirm: (input) => ({
      summary: `Add a ${typeTitle(stringArg(input, "panel_type"))} panel`,
      detail: input.config == undefined ? undefined : JSON.stringify(input.config, undefined, 2),
    }),
    run: async (input) => {
      const type = typeArg(input);
      const id = getPanelIdForType(type);
      const given =
        input.config == undefined ? undefined : (objectArg(input, "config") as PanelConfig);
      if (given) {
        checkPanelsOnce(id, given);
      }
      const title = titleConfig(input);
      const config = given || title ? { ...given, ...title } : undefined;
      actions.addPanel({ id, config, ...placement(input) });
      return `Added ${id}.`;
    },
  };

  const updatePanelConfig: AgentTool = {
    name: "update_panel_config",
    description: `Change a panel's raw config, for what its settings don't cover: the given keys replace the panel's top-level keys (read the config with get_layout first and send whole values). Prefer change_settings and run_setting_action, which take what the settings sidebar shows. Values of another kind than the current config's are refused, and new top-level keys the panel's settings don't then show are undone. Set "${PANEL_TITLE_CONFIG_KEY}" to rename the panel. ${TABS_HELP}`,
    inputSchema: {
      type: "object",
      properties: {
        panel_id: PANEL_ID_SCHEMA,
        config: { type: "object", description: "Top-level keys to replace, with whole values" },
      },
      required: ["panel_id", "config"],
      additionalProperties: false,
    },
    confirm: (input) => ({
      summary: `Change the settings of ${panelTitle(stringArg(input, "panel_id"))}`,
      detail: JSON.stringify(input.config, undefined, 2),
    }),
    run: async (input, signal) => {
      const id = panelArg(input, "panel_id");
      const config = objectArg(input, "config") as PanelConfig;
      if (Object.values(config).some((value) => isCompacted(value))) {
        throw new Error(
          "Not changed: the config holds values get_layout cut (…). Send whole values, or change them with change_settings.",
        );
      }
      const current = layoutData().configById[id] ?? {};
      if (isContainerPanel(id) && "tabs" in config) {
        checkTabs(current, config.tabs);
      }
      const { errors, adds } = checkConfigChange(current, config, [PANEL_TITLE_CONFIG_KEY]);
      if (errors.length > 0) {
        throw new Error(`Not changed: ${errors.join("; ")}. ${SETTINGS_HINT}`);
      }
      const tree = deps.getSettingsTree(id);
      const before = tree && settingsTreeLines(tree.nodes).join("\n");
      actions.savePanelConfigs({ configs: [{ id, config }] });
      if (adds && before != undefined) {
        const after = await settledTree(() => deps.getSettingsTree(id), tree, signal);
        if (after && settingsTreeLines(after.nodes).join("\n") === before) {
          // The panel ignored the new entries: its own format differs from what the model wrote.
          const previous = Object.fromEntries(
            Object.keys(config).map((key) => [key, current[key]]),
          );
          actions.savePanelConfigs({ configs: [{ id, config: previous }] });
          throw new Error(
            `Undone: ${panelTitle(id)}'s settings didn't change, so it doesn't read these new keys. ${SETTINGS_HINT}`,
          );
        }
      }
      return `Updated ${id}.`;
    },
  };

  const closePanel: AgentTool = {
    name: "close_panel",
    description: "Close a panel.",
    inputSchema: {
      type: "object",
      properties: { panel_id: PANEL_ID_SCHEMA },
      required: ["panel_id"],
      additionalProperties: false,
    },
    confirm: (input) => ({ summary: `Close ${panelTitle(stringArg(input, "panel_id"))}` }),
    run: async (input) => {
      const id = panelArg(input, "panel_id");
      actions.closePanel({ id });
      return `Closed ${id}.`;
    },
  };

  const movePanel: AgentTool = {
    name: "move_panel",
    description:
      "Move a panel somewhere else in the layout, also into or out of a Tab panel's tabs. It keeps its config.",
    inputSchema: {
      type: "object",
      properties: { panel_id: PANEL_ID_SCHEMA, ...placementSchema },
      required: ["panel_id"],
      additionalProperties: false,
    },
    confirm: (input) => ({ summary: `Move ${panelTitle(stringArg(input, "panel_id"))}` }),
    run: async (input) => {
      const id = panelArg(input, "panel_id");
      actions.addPanel({ id, ...placement(input, id) });
      return `Moved ${id}.`;
    },
  };

  const arrangeLayout: AgentTool = {
    name: "arrange_layout",
    description: `Rearrange the panels of the top-level tree: a new tree with exactly its panel ids (from get_layout). A node is {"panels": [ids], "active"?: id} (panels stacked as tabs in one group) or {"direction": "row"|"column", "children": [nodes], "sizes"?: [percent]}. Panels inside a Tab panel aren't in this tree: arrange those by sending the Tab panel's tabs with update_panel_config, and move panels between trees with move_panel.`,
    inputSchema: {
      type: "object",
      properties: {
        layout: { type: "object", description: "The new tree's root node, in the format above" },
      },
      required: ["layout"],
      additionalProperties: false,
    },
    confirm: (input) => ({
      summary: "Rearrange the panels",
      detail: JSON.stringify(input.layout, undefined, 2),
    }),
    run: async (input) => {
      const layout = input.layout;
      if (!isLayoutNode(layout)) {
        throw new Error("layout is not a valid tree of panels, rows and columns");
      }
      checkSamePanels([layoutData().layout], [layout], "The tree");
      actions.changePanelLayout({ layout });
      return "Rearranged.";
    },
  };

  const setVariables: AgentTool = {
    name: "set_variables",
    description:
      "Set global variables, which panels and message paths can use as $name. Other variables stay.",
    inputSchema: {
      type: "object",
      properties: {
        variables: {
          type: "object",
          description: 'Names without $ to values, e.g. {"robot": "r1"}',
        },
      },
      required: ["variables"],
      additionalProperties: false,
    },
    confirm: (input) => ({
      summary: "Set global variables",
      detail: JSON.stringify(input.variables, undefined, 2),
    }),
    run: async (input) => {
      actions.setGlobalVariables(objectArg(input, "variables") as LayoutData["globalVariables"]);
      return "Set.";
    },
  };

  /**
   * The script a write replaces: the one named by id, or the one of the same name. Writing a
   * script of the same name again is a fix of it, not a second script whose topic clashes.
   */
  const scriptIdFor = (input: Record<string, unknown>) => {
    const scripts = actions.getCurrentLayoutState().selectedLayout?.data?.userNodes ?? {};
    const name = stringArg(input, "name");
    return (
      optionalString(input, "script_id") ??
      Object.entries(scripts).find(([, script]) => script.name === name)?.[0]
    );
  };

  const writeUserScript: AgentTool = {
    name: "write_user_script",
    description: `Create or replace a user script: TypeScript that turns messages of input topics into a new topic, computed live in the app. Format:
import { Input } from "./types";
export const inputs = ["/input_topic"];
export const output = "${DEFAULT_STUDIO_SCRIPT_PREFIX}my_topic";
type Out = { value: number };
export default function script(event: Input<"/input_topic">): Out | undefined {
  return { value: event.message.some_field }; // undefined publishes nothing
}
The output topic must start with ${DEFAULT_STUDIO_SCRIPT_PREFIX}. Returns compile errors to fix, if any. Then show the output with open_in_panel.`,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Short name shown in the script editor" },
        source_code: { type: "string", description: "The whole script, in the format above" },
        script_id: {
          type: "string",
          description:
            "Id of a script to replace (get_layout); a script of the same name is replaced too",
        },
      },
      required: ["name", "source_code"],
      additionalProperties: false,
    },
    confirm: (input) => ({
      summary: `${scriptIdFor(input) == undefined ? "Create" : "Replace"} the user script "${stringArg(input, "name")}"`,
      detail: stringArg(input, "source_code"),
      // A script runs code: the user reads each one before it does.
      ask: true,
    }),
    run: async (input, signal) => {
      const name = stringArg(input, "name");
      const sourceCode = stringArg(input, "source_code");
      const layout = actions.getCurrentLayoutState().selectedLayout;
      const scripts = layout?.data?.userNodes ?? {};
      const id = scriptIdFor(input) ?? randomUUID();
      // The user approved this code in the agent's prompt, so it needn't ask again.
      const trusted =
        layout != undefined &&
        (await trustApprovedScriptEdit(layout.id, scripts, {
          ...scripts,
          [id]: { name, sourceCode },
        }));
      const before = deps.getScriptDiagnostics(id);
      actions.setUserScripts({ [id]: { name, sourceCode } });
      if (!trusted) {
        return `Saved script ${id}. The layout has scripts the user hasn't allowed yet, so the app asks them whether to run scripts; it runs once they allow it.`;
      }
      // Compiling happens in the script player's worker; its diagnostics arrive in the store.
      const deadline = Date.now() + COMPILE_WAIT_MS;
      while (deps.getScriptDiagnostics(id) === before && Date.now() < deadline && !signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      const diagnostics = deps.getScriptDiagnostics(id);
      if (diagnostics == undefined || diagnostics === before) {
        return `Saved script ${id}. It compiles when data flows; check its output topic.`;
      }
      if (diagnostics.length === 0) {
        return `Saved script ${id}; it compiled without errors.`;
      }
      const lines = diagnostics.map((d) => `line ${d.startLineNumber ?? "?"}: ${d.message}`);
      return `Saved script ${id}, but it has problems:\n${lines.join("\n")}`;
    },
  };

  /**
   * How an agent changes a panel of this type, for any panel: through the settings of the ones in
   * the layout, else its raw config, whose keys and value kinds the panel's defaults show.
   */
  const changingSection = async (info: PanelInfo): Promise<string> => {
    const ids = getAllPanelIds(layoutData()).filter((id) => getPanelTypeFromId(id) === info.type);
    const lines = [
      "## Changing it",
      ids.length > 0
        ? `In this layout: ${ids.join(", ")}. get_panel_settings on one lists the rows of its settings (the settings below) with their paths, current values, the kind of value each takes, and buttons.`
        : "None is in the layout. Once one is (open_in_panel or add_panel), get_panel_settings lists the rows of its settings (the settings below) with paths, values, value kinds and buttons.",
      "change_settings sets values, run_setting_action presses buttons such as adding a layer or series, show_setting points the user at a row. Use these over update_panel_config: they take exactly what the sidebar takes and refuse anything else.",
    ];
    let defaults: PanelConfig | undefined;
    try {
      defaults = (await info.module()).default.defaultConfig;
    } catch {
      // A panel that fails to load still has its guide.
    }
    const keys = Object.entries(defaults ?? {}).map(
      ([key, value]) => `${key}: ${kindLabel(value)}`,
    );
    if (keys.length > 0) {
      lines.push(
        `Raw config keys (update_panel_config; send values of these kinds): ${keys.join(", ")}`,
      );
    }
    return lines.join("\n");
  };

  const getPanelDocs: AgentTool = {
    name: "get_panel_docs",
    description:
      "A panel type's guide: what it is for, its toolbar buttons, every setting with what it does, keyboard and mouse input. Use it to explain how to use a panel or where something is set.",
    inputSchema: {
      type: "object",
      properties: {
        panel_type: { type: "string", description: "A type from get_panel_types, e.g. Plot" },
      },
      required: ["panel_type"],
      additionalProperties: false,
    },
    run: async (input) => {
      const info = panelCatalog.getPanelByType(typeArg(input))!;
      const changing = await changingSection(info);
      if (!info.docs) {
        return `${info.title}: ${info.description ?? ""}\nThis panel has no guide.\n${changing}`;
      }
      const docs = (await info.docs()).default;
      const { schemas, sections } = docSections(info, docs, {
        t: i18next.getFixedT(null, "panelToolbar"),
        tButtons: i18next.getFixedT(null, "panelButtons"),
        tShortcuts: i18next.getFixedT(null, "keyboardShortcuts"),
      });
      // How to change it comes first: a long guide is cut at the end.
      const lines = [`# ${info.title}`, docs.intro, changing];
      for (const section of sections) {
        lines.push(`## ${section.title}`);
        for (const row of section.rows) {
          lines.push(
            `- ${row.group != undefined ? `${row.group} › ` : ""}${row.term}: ${row.text}`,
          );
        }
      }
      if (schemas.length > 0) {
        lines.push(`## Schemas it reads\n${schemas.join(", ")}`);
      }
      return capText(lines.join("\n"), "answer from the part shown");
    },
  };

  const getPanelSettings: AgentTool = {
    name: "get_panel_settings",
    description:
      "The settings a panel in the layout shows in its settings sidebar right now: each row's path (for show_setting and change_settings), its labels, current value, the kind of value it takes and help, and each row's buttons (for run_setting_action, e.g. adding a layer or series).",
    inputSchema: {
      type: "object",
      properties: { panel_id: PANEL_ID_SCHEMA },
      required: ["panel_id"],
      additionalProperties: false,
    },
    run: async (input) => {
      const id = panelArg(input, "panel_id");
      const tree = deps.getSettingsTree(id);
      if (!tree) {
        return `${panelTitle(id)} shows no settings yet; it draws them once it is on screen.`;
      }
      const lines = [`Settings of ${panelTitle(id)} (${id}):`, ...settingsTreeLines(tree.nodes)];
      return capText(
        lines.join("\n"),
        "show_setting and change_settings take any row path you already know",
      );
    },
  };

  /** The panel's settings tree, or why there is none to change */
  const treeOf = (id: string): Immutable<SettingsTree> => {
    const tree = deps.getSettingsTree(id);
    if (!tree) {
      throw new Error(
        `${panelTitle(id)} shows no settings yet; it draws them once it is on screen.`,
      );
    }
    return tree;
  };
  /** The rows a change added, so the model can go on with e.g. the new layer's path */
  const newRows = (before: readonly string[], after: Immutable<SettingsTree> | undefined) => {
    const added = after ? settingsTreeLines(after.nodes).filter((l) => !before.includes(l)) : [];
    return added.length > 0
      ? `\nNew or changed rows:\n${capText(added.join("\n"), "get_panel_settings lists every row")}`
      : "";
  };

  const changeSettings: AgentTool = {
    name: "change_settings",
    description:
      'Change settings of a panel in the layout the way its settings sidebar does, checked against what each row takes. Works for every panel: get paths and value kinds from get_panel_settings. `null` clears a field; a node\'s [..., "visible"] row shows or hides it. Several changes go in one call, applied in order.',
    inputSchema: {
      type: "object",
      properties: {
        panel_id: PANEL_ID_SCHEMA,
        changes: {
          type: "array",
          description: "Changes to apply in order",
          items: {
            type: "object",
            properties: {
              path: {
                type: "array",
                items: { type: "string" },
                description: "A field's path from get_panel_settings",
              },
              // One plain type: Gemini and some local servers reject a schema without one.
              value: {
                type: "string",
                description:
                  'The new value of the kind get_panel_settings shows: text as is, anything else as JSON (3, true, [1,0,0]); "null" clears the field',
              },
            },
            required: ["path", "value"],
            additionalProperties: false,
          },
        },
      },
      required: ["panel_id", "changes"],
      additionalProperties: false,
    },
    confirm: (input) => ({
      summary: `Change the settings of ${panelTitle(stringArg(input, "panel_id"))}`,
      detail: JSON.stringify(input.changes, undefined, 2),
    }),
    run: async (input, signal) => {
      const id = panelArg(input, "panel_id");
      const changes = input.changes;
      if (!Array.isArray(changes) || changes.length === 0) {
        throw new Error("changes must list at least one { path, value }");
      }
      const tree = treeOf(id);
      const before = settingsTreeLines(tree.nodes);
      // Every change is checked before any is made, so a bad one leaves the panel as it was.
      const updates = changes.map((change: { path?: unknown; value?: unknown }) => {
        const { path, value: sent } = change;
        if (!Array.isArray(path) || !path.every((key) => typeof key === "string")) {
          throw new Error("Each change needs a path: an array of strings from get_panel_settings");
        }
        const row = settingsRow(tree.nodes, path);
        const name = JSON.stringify(path);
        if (row == undefined || row.kind === "node") {
          throw new Error(
            `${panelTitle(id)} has no setting ${name}${row ? " (that's a group: name one of its fields)" : ""}. get_panel_settings lists its rows.`,
          );
        }
        // The schema asks for text: a value that doesn't fit as text is read as JSON.
        const parsed = sent === "null" ? null : parseJsonText(sent);
        if (row.kind === "visible") {
          if (typeof parsed !== "boolean") {
            throw new Error(`${name} takes true or false`);
          }
          return { path, input: "boolean" as const, value: parsed };
        }
        const value =
          sent !== "null" && settingValueError(row.field, sent) == undefined ? sent : parsed;
        const error = settingValueError(row.field, value);
        if (error != undefined) {
          throw new Error(`${name} ${error}. Nothing was changed.`);
        }
        return { path, input: row.field.input, value: value ?? undefined };
      });
      // One at a time, each through the newest tree: some panels' handlers hold the config they
      // were drawn with, so a second change through the same handler would drop the first.
      let after: Immutable<SettingsTree> | undefined = tree;
      for (const payload of updates) {
        // The payload's value was checked against the field's input above.
        if (after == undefined) {
          throw new Error(`${panelTitle(id)} closed while changing its settings.`);
        }
        after.actionHandler({ action: "update", payload } as SettingsTreeAction);
        after = await settledTree(() => deps.getSettingsTree(id), after, signal);
      }
      return `Changed ${updates.length} setting${updates.length === 1 ? "" : "s"} of ${panelTitle(id)}.${newRows(before, after)}`;
    },
  };

  const runSettingAction: AgentTool = {
    name: "run_setting_action",
    description:
      "Press a button in a panel's settings, e.g. \"Add grid\" on a 3D panel's custom layers or adding a series: get the buttons from get_panel_settings. Returns the rows the button added, whose fields change_settings then sets.",
    inputSchema: {
      type: "object",
      properties: {
        panel_id: PANEL_ID_SCHEMA,
        path: {
          type: "array",
          items: { type: "string" },
          description: "The path of the row with the button",
        },
        action: { type: "string", description: "The button's id from get_panel_settings" },
      },
      required: ["panel_id", "path", "action"],
      additionalProperties: false,
    },
    confirm: (input) => ({
      summary: `Press "${optionalString(input, "action") ?? ""}" in the settings of ${panelTitle(stringArg(input, "panel_id"))}`,
    }),
    run: async (input, signal) => {
      const id = panelArg(input, "panel_id");
      const path = stringList(input, "path");
      const wanted = stringArg(input, "action");
      const tree = treeOf(id);
      const row = settingsRow(tree.nodes, path);
      if (row?.kind !== "node") {
        throw new Error(
          `${panelTitle(id)} has no settings row ${JSON.stringify(path)} with buttons. get_panel_settings lists them.`,
        );
      }
      const buttons = nodeActions(row.node);
      const action = buttons.find(
        (button) =>
          button.id === wanted || button.label.toLowerCase() === wanted.trim().toLowerCase(),
      );
      if (!action) {
        const list = buttons.map((button) => `"${button.id}" (${button.label})`).join(", ");
        throw new Error(
          `${JSON.stringify(path)} has no button ${JSON.stringify(wanted)}; ${list === "" ? "it has none" : `its buttons: ${list}`}.`,
        );
      }
      const before = settingsTreeLines(tree.nodes);
      tree.actionHandler({ action: "perform-node-action", payload: { id: action.id, path } });
      const after = await settledTree(() => deps.getSettingsTree(id), tree, signal);
      return `Pressed "${action.label}" in ${panelTitle(id)}.${newRows(before, after)}`;
    },
  };

  const showSetting: AgentTool = {
    name: "show_setting",
    description:
      "Point the user at a setting: selects the panel, opens its settings sidebar, scrolls to the row and makes it blink for a few seconds. Use it when explaining where something is changed.",
    inputSchema: {
      type: "object",
      properties: {
        panel_id: PANEL_ID_SCHEMA,
        path: {
          type: "array",
          items: { type: "string" },
          description: "The row's path from get_panel_settings",
        },
      },
      required: ["panel_id", "path"],
      additionalProperties: false,
    },
    changes: true,
    run: async (input) => {
      const id = panelArg(input, "panel_id");
      const path = stringList(input, "path");
      const tree = deps.getSettingsTree(id);
      if (!tree || settingsRow(tree.nodes, path) == undefined) {
        throw new Error(
          `${panelTitle(id)} has no setting ${JSON.stringify(path)}. get_panel_settings lists its rows.`,
        );
      }
      deps.showSetting(id, path);
      return `Showing ${JSON.stringify(path)} in the settings of ${panelTitle(id)}`;
    },
  };

  const lookAtPanel: AgentTool = {
    name: "look_at_panel",
    description:
      "See a panel as the user does: a screenshot of it, for what data alone doesn't show (a 3D scene, an image, how a plot looks). The user approves each screenshot.",
    inputSchema: {
      type: "object",
      properties: { panel_id: PANEL_ID_SCHEMA },
      required: ["panel_id"],
      additionalProperties: false,
    },
    confirm: (input) => ({
      summary: `Take a screenshot of ${panelTitle(stringArg(input, "panel_id"))} for the model`,
      // The browser only asks to share the tab right after a click, so each one needs the card.
      // A model that can't see gets no screenshot, so there's nothing to approve.
      ...(deps.vision && { ask: true as const }),
    }),
    run: async (input) => {
      const id = panelArg(input, "panel_id");
      if (!deps.vision) {
        return "This model can't see images; read the panel's data with get_panel_settings, get_messages or get_message_at instead, or ask the user to switch to a model that takes images.";
      }
      return { text: `Screenshot of ${panelTitle(id)} (${id})`, image: await capturePanel(id) };
    },
  };

  const clipSeconds = (input: Record<string, unknown>): number =>
    Math.min(MAX_CLIP_S, Math.max(1, numberArg(input, "duration_s") ?? DEFAULT_CLIP_S));
  const clipRequest = (input: Record<string, unknown>): ClipRequest =>
    parseClipRequest(input, getAllPanelIds(layoutData()));
  /** A clip panel's name: its title, else its type, else what it shows. */
  const clipPanelTitle = (panel: ClipPanel): string =>
    "panelId" in panel
      ? panelTitle(panel.panelId)
      : (panel.title ??
        (panel.panelType != undefined ? typeTitle(panel.panelType) : panel.paths.join(", ")));
  /** e.g. "9:16 GIF of Image above Gauge" */
  const clipLabel = ({ format, arrangement, panels }: ClipRequest): string =>
    `${format} GIF of ${panels.map(clipPanelTitle).join(arrangement === "vertical" ? " above " : " beside ")}`;
  const recordClip: AgentTool = {
    name: "record_clip",
    description: `Record a GIF (a short video) of one or more panels while the recording plays, for the user to watch or share, e.g. to show how something moves, or a camera with its speed below it. The panels are laid out at the format's size while recording, whatever their size on screen. A panel can be one of the layout, or one made just for the clip from paths (as open_in_panel takes them), which never enters the layout and is gone after the clip. You can't see the clip, but the result says per panel how many messages its paths got while recording and the last value, so you can tell an empty or wrong panel. The user approves each one, and it plays at the current speed.`,
    inputSchema: {
      type: "object",
      properties: {
        panels: {
          type: "array",
          items: {
            type: "object",
            properties: {
              panel_id: { type: "string", description: "A panel of the layout" },
              paths: {
                type: "array",
                items: { type: "string" },
                description:
                  "Instead of panel_id: topics or message paths for a panel made just for the clip",
              },
              panel_type: {
                type: "string",
                description: "With paths: the new panel's type; default the best for the paths",
              },
              ...titleSchema,
            },
            additionalProperties: false,
          },
          description:
            "Panels in the clip, in order: top to bottom, or left to right. A Tab panel's id records its shown tab.",
        },
        format: {
          type: "string",
          enum: CLIP_FORMAT_NAMES,
          description: `Video size, default "16:9". ${CLIP_FORMAT_NAMES.map((name) => `${name}: ${CLIP_FORMATS[name].width}×${CLIP_FORMATS[name].height}, at most ${maxPanels(name, defaultArrangement(name))} panels`).join("; ")}. 9:16 suits phones.`,
        },
        arrangement: {
          type: "string",
          enum: CLIP_ARRANGEMENTS,
          description:
            'How several panels share the frame: "vertical" stacks them top to bottom, "horizontal" puts them side by side. Default: vertical for 9:16 and 1:1, horizontal for 16:9 and 4:3.',
        },
        start_s: { type: "number", description: "Seconds since start; default the playhead" },
        duration_s: {
          type: "number",
          description: `Seconds, ${DEFAULT_CLIP_S} by default, at most ${MAX_CLIP_S}`,
        },
      },
      additionalProperties: false,
    },
    confirm: (input) => ({
      summary: `Record a ${clipSeconds(input)} s ${clipLabel(clipRequest(input))}`,
      // The browser only asks to share the tab right after a click, so each one needs the card.
      ask: true,
    }),
    run: async (input, signal) => {
      const request = clipRequest(input);
      const seconds = clipSeconds(input);
      const startS = numberArg(input, "start_s");
      const pipeline = deps.getPipeline();
      const { seekPlayback, startPlayback, pausePlayback, playerState } = pipeline;
      if (!startPlayback || !pausePlayback) {
        throw new Error("This data source has no playback controls");
      }
      const data = layoutData();
      const made = await Promise.all(
        request.panels.map(async (panel) =>
          "panelId" in panel ? undefined : await newPanel(panel),
        ),
      );
      const topicNames = new Set(pipeline.sortedTopics.map((topic) => topic.name));
      const recorded = request.panels.map((panel, i) => {
        const fresh = made[i];
        return "panelId" in panel
          ? {
              id: panel.panelId,
              label: `${clipPanelTitle(panel)} (${panel.panelId})`,
              paths: configPaths(data.configById[panel.panelId], topicNames),
            }
          : {
              id: fresh!.id,
              label: `${clipPanelTitle({ ...panel, panelType: fresh!.type })} (made for the clip)`,
              paths: panel.paths,
            };
      });
      const throwaway = made.filter((panel) => panel != undefined);
      // The clip's own panels get a layout of their own: the user's layout never sees them.
      if (throwaway.length > 0) {
        useClipPanels.setState({
          layout: {
            configById: Object.fromEntries(throwaway.map(({ id, config }) => [id, config ?? {}])),
            globalVariables: data.globalVariables,
            userNodes: data.userNodes,
            playbackConfig: data.playbackConfig,
          },
        });
        for (const { id, drop } of throwaway) {
          if (drop) {
            queuePanelDrop(id, drop);
          }
        }
      }
      // Every topic the panels show flows while recording, also for panels that read it in
      // blocks, so the report can count its messages.
      const topics = new Set(
        recorded.flatMap(({ paths }) =>
          paths.map((path) => parseMessagePath(path)?.topicName ?? path),
        ),
      );
      const subscriberId = `agent-clip-${randomUUID()}`;
      pipeline.setSubscriptions(
        subscriberId,
        [...topics].map((topic) => ({ topic, preloadType: "partial" })),
      );
      // Leave playback as the user had it: pause only what this tool started.
      const playback = { started: false };
      let tally: ReturnType<typeof tallyMessages> | undefined;
      try {
        await panelsOnScreen(
          throwaway.map(({ id }) => id),
          signal,
        );
        const { startTime, endTime, isPlaying } = playerState.activeData ?? {};
        if (startS != undefined && seekPlayback && startTime && endTime) {
          // Before the share prompt, so the panel has the moment loaded when recording starts.
          const clamped = Math.min(Math.max(0, startS), toSec(subtract(endTime, startTime)));
          seekPlayback(add(startTime, fromSec(clamped)));
        }
        const video = await recordClipVideo(
          {
            format: request.format,
            arrangement: request.arrangement,
            panelIds: recorded.map(({ id }) => id),
          },
          {
            durationMs: seconds * 1000,
            onStart: () => {
              tally = tallyMessages(deps.subscribePipeline, topics);
              playback.started = isPlaying !== true;
              startPlayback();
            },
            signal,
          },
        );
        const { width, height } = CLIP_FORMATS[request.format];
        return {
          text: `Recorded a ${seconds} s ${clipLabel(request)} (${width}×${height}); the user can play and download it in the chat.${throwaway.length > 0 ? " The panels made for it are gone again." : ""}\n${clipReport(recorded, tally?.tallies ?? new Map())}`,
          video,
        };
      } finally {
        tally?.stop();
        if (playback.started) {
          pausePlayback();
        }
        pipeline.setSubscriptions(subscriberId, []);
        if (throwaway.length > 0) {
          useClipPanels.setState({ layout: undefined });
          for (const { id } of throwaway) {
            clearPanelDrop(id);
          }
        }
      }
    },
  };

  return [
    getLayout,
    getPanelTypes,
    openInPanel,
    addPanel,
    movePanel,
    updatePanelConfig,
    closePanel,
    arrangeLayout,
    setVariables,
    writeUserScript,
    getPanelDocs,
    getPanelSettings,
    changeSettings,
    runSettingAction,
    showSetting,
    recordClip,
    // Always listed, so switching models keeps the tool list (and the prompt cache) the same.
    lookAtPanel,
  ];
}
