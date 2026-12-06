// SPDX-License-Identifier: MPL-2.0

import CloseIcon from "@mui/icons-material/Close";
import {
  Button,
  Chip,
  Dialog,
  IconButton,
  LinearProgress,
  List,
  ListItemButton,
  ListItemText,
  TextField,
  Typography,
} from "@mui/material";
import { TFunction } from "i18next";
import { Fragment, Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { makeStyles } from "tss-react/mui";

import { useAsync } from "@digitalis/hooks";
import Log from "@digitalis/log";
import type { Immutable, SettingsTreeNodes } from "@digitalis/suite";
import { PanelButton, PanelButtonPreview } from "@digitalis/suite-base/components/PanelButton";
import { useHighlightStyles } from "@digitalis/suite-base/components/SettingsTreeEditor/settingsHighlight";
import { PanelInfo, usePanelCatalog } from "@digitalis/suite-base/context/PanelCatalogContext";
import type { GlobalVariables } from "@digitalis/suite-base/hooks/useGlobalVariables";
import type { DocumentedNodes } from "@digitalis/suite-base/panels/shared/documentedSettings";
import { shortcutRows } from "@digitalis/suite-base/util/keyboardShortcuts";
import { customTypography } from "@digitalis/theme";

import { usePanelGuideStore } from "./PanelGuide";
import type { DemoData } from "./demoPlayer";

const log = Log.getLogger(__filename);

type Nodes = Immutable<SettingsTreeNodes>;

/** One fact the panel's declarations can't tell: [term, explanation]. */
export type PanelDocsItem = readonly [term: string, text: string];

/** One group of short facts, e.g. "Data". */
export type PanelDocsSection = {
  title: string;
  items: readonly PanelDocsItem[];
};

/**
 * One thing a user wants to do, as numbered steps of one action each. Steps may mark UI labels
 * as **bold** and paths as `code`.
 */
export type PanelDocsTask = {
  /** Starts with a verb, e.g. "Plot one value against another". */
  title: string;
  /** One short sentence: why or when you'd do it. */
  intro?: string;
  steps: readonly string[];
  /**
   * Config the demo switches to on "Show me", merged over the demo's config. Only for tasks whose
   * result is visible in the demo.
   */
  demo?: Record<string, unknown>;
};

/** The task a demo shows: its title and config. */
export type DemoTask = {
  title: string;
  config: Record<string, unknown>;
  steps: readonly string[];
  /** The step being shown; past the last step the demo just shows the result. */
  step: number;
  /** Counts Show me clicks, so showing the same task again resets its config. */
  run: number;
};

/** How long each step of a task stays highlighted in the demo. */
export const DEMO_STEP_MS = 1800;

/** The **bold** UI labels of a step, with menu paths ("Settings › X Axis") split up. */
function stepLabels(step: string): string[] {
  return [...step.matchAll(/\*\*([^*]+)\*\*/g)]
    .flatMap((match) => match[1]!.split(" › "))
    .filter((label) => label !== "Settings");
}

type FoundRow = { path: string[]; node: string[] };

/** The first row (node, field, or a node's action) labeled `label`, depth first. */
function findRow(nodes: Nodes, label: string, path: readonly string[] = []): FoundRow | undefined {
  for (const [key, node] of Object.entries(nodes)) {
    if (node == undefined) {
      continue;
    }
    const nodePath = [...path, key];
    if (
      node.label === label ||
      node.actions?.some((action) => action.type === "action" && action.label === label) === true
    ) {
      return { path: nodePath, node: nodePath };
    }
    for (const [fieldKey, field] of Object.entries(node.fields ?? {})) {
      if (field?.label === label) {
        return { path: [...nodePath, fieldKey], node: nodePath };
      }
    }
    const found = findRow(node.children ?? {}, label, nodePath);
    if (found) {
      return found;
    }
  }
  return undefined;
}

/** A field of the node at `path` labeled `label`, else the first row under it. */
function findInNode(nodes: Nodes, path: readonly string[], label: string): FoundRow | undefined {
  let node: Nodes[string];
  let current: Nodes = nodes;
  for (const key of path) {
    node = current[key];
    current = node?.children ?? {};
  }
  for (const [fieldKey, field] of Object.entries(node?.fields ?? {})) {
    if (field?.label === label) {
      return { path: [...path, fieldKey], node: [...path] };
    }
  }
  return findRow(current, label, path);
}

/**
 * The settings row each step names, found by its bold labels in the panel's live settings tree:
 * first in the node the previous label found (e.g. **Value** under **X Axis**), else anywhere.
 * Labels that aren't rows (option values, other panels) are skipped.
 */
export function stepSettingsPaths(
  nodes: Nodes,
  steps: readonly string[],
): (string[] | undefined)[] {
  let context: string[] = [];
  return steps.map((step) => {
    let found: string[] | undefined;
    for (const label of stepLabels(step)) {
      const row =
        (context.length > 0 ? findInNode(nodes, context, label) : undefined) ??
        findRow(nodes, label);
      if (row) {
        found = row.path;
        context = row.node;
      }
    }
    return found;
  });
}

/** One live panel at the top of the guide page, on synthetic data. */
export type PanelDemo = {
  /** What the sample data is, so the reader knows what to look for. */
  caption: string;
  data: DemoData;
  config: Record<string, unknown>;
  globalVariables?: GlobalVariables;
  /** Panels shown to the right of the demo's panel, by panel id ("Type!id"), with their configs. */
  beside?: Record<string, Record<string, unknown>>;
};

/**
 * In-app documentation for a panel, shown in the panel guide (the ⓘ button in a panel's toolbar,
 * or the app menu). Lives next to the panel and loads lazily. Everything the panel declares comes
 * from those declarations, so docs can't drift: buttons from its `buttons.ts`, settings from its
 * own settings builder, keyboard and mouse input from `PanelInfo.shortcuts`, schemas from its
 * constants. `sections` hold only what no declaration can tell.
 */
export type PanelDocs = {
  /** One short sentence: what the panel is for. */
  intro: string;
  /** Schemas the panel reads, from the panel's own constants. */
  schemas?: Iterable<string>;
  /** Schemas a topic needs to be opened in a new panel of this kind ("Open in"); else `schemas`. */
  openInSchemas?: Iterable<string>;
  /** The panel's declared buttons, in the order it draws them. */
  buttons?: readonly PanelButton[];
  /**
   * The panel's settings tree, built by the panel's own builder: for its default config, or with
   * `config` merged over it (how a demo task sets the panel up, so tests can check its steps).
   */
  settings?: (config?: Readonly<Record<string, unknown>>) => DocumentedNodes;
  /** A live demo of the panel; import it lazily so its data loads only when the demo is shown. */
  demo?: () => Promise<{ default: PanelDemo }>;
  /** What users come to do with the panel, shown first. */
  tasks?: readonly PanelDocsTask[];
  /** Short facts no declaration covers, e.g. what a message path accepts. */
  sections?: readonly PanelDocsSection[];
};

/** [label path, label, help] rows for every documented node and field, in tree order. */
export function settingsRows(
  nodes: DocumentedNodes,
  path: readonly string[] = [],
): { path: string; label: string; help: string }[] {
  return Object.values(nodes).flatMap((node) => {
    if (node == undefined) {
      return [];
    }
    const nodePath = node.label != undefined ? [...path, node.label] : path;
    const rows = [];
    if (node.help != undefined && node.label != undefined) {
      rows.push({ path: path.join(" › "), label: node.label, help: node.help });
    }
    for (const field of Object.values(node.fields ?? {})) {
      if (field != undefined) {
        rows.push({ path: nodePath.join(" › "), label: field.label, help: field.help });
      }
    }
    // Actions (e.g. "Send test alert") are listed when they have a tooltip.
    for (const action of node.actions ?? []) {
      if (action.type === "action" && action.tooltip != undefined) {
        rows.push({ path: nodePath.join(" › "), label: action.label, help: action.tooltip });
      }
    }
    return [...rows, ...settingsRows(node.children ?? {}, nodePath)];
  });
}

/**
 * Merges encoding variants of one schema (ROS 1/2 `pkg/msg/Name`, `ros.pkg.Name`, `foxglove::X`,
 * `foxglove_msgs/X`) into one display name, sorted.
 */
export function schemaDisplayNames(names: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const name of names) {
    out.add(
      name
        .replace("/msg/", "/")
        .replace(/^ros\.([^.]+)\.([^.]+)$/, "$1/$2")
        .replace(/^foxglove(?:::|_msgs\/)/, "foxglove."),
    );
  }
  return [...out].sort();
}

export type Row = {
  term: string;
  text: string;
  button?: PanelButton;
  /** Formatted keys and gestures, for keyboard and mouse rows. */
  keys?: string[];
  /** Sub-heading the row sits under, e.g. a settings node's path. */
  group?: string;
  /** A task's purpose, above its steps. */
  intro?: string;
  /** A task's steps, drawn as a numbered list; `text` holds them as one line. */
  steps?: readonly string[];
  /** A task's config for the demo's "Show me". */
  demo?: Record<string, unknown>;
};
export type Section = { title: string; rows: Row[] };

/** The translations a panel's docs are written in. */
export type DocsTranslations = {
  t: TFunction<"panelToolbar">;
  tButtons: TFunction<"panelButtons">;
  tShortcuts: TFunction<"keyboardShortcuts">;
};

/**
 * A panel's docs as display sections, for the panel guide and the agent: the hand-written facts
 * first, then what's generated from the panel's declarations (buttons, settings, keyboard and
 * mouse), and the schemas it reads.
 */
export function docSections(
  info: PanelInfo,
  docs: PanelDocs,
  { t, tButtons, tShortcuts }: DocsTranslations,
): { schemas: string[]; sections: Section[] } {
  const schemas = schemaDisplayNames(docs.schemas ?? []);
  const sections: Section[] = [];
  if (docs.tasks != undefined && docs.tasks.length > 0) {
    sections.push({
      title: t("tasks"),
      rows: docs.tasks.map((task) => ({
        term: task.title,
        text: [task.intro, ...task.steps.map((step, index) => `${index + 1}. ${step}`)]
          .filter(Boolean)
          .join(" "),
        intro: task.intro,
        steps: task.steps,
        demo: task.demo,
      })),
    });
  }
  for (const section of docs.sections ?? []) {
    sections.push({
      title: section.title,
      rows: section.items.map(([term, text]) => ({ term, text })),
    });
  }
  if (docs.buttons != undefined && docs.buttons.length > 0) {
    sections.push({
      title: t("buttons"),
      rows: docs.buttons.map((button) => ({
        term: tButtons(`${button.id}.title`),
        text: tButtons(`${button.id}.help`),
        button,
      })),
    });
  }
  // One section; each settings node's path is a sub-heading.
  const settings = settingsRows(docs.settings?.() ?? {}).map(
    (row): Row => ({ term: row.label, text: row.help, group: row.path || undefined }),
  );
  if (settings.length > 0) {
    sections.push({ title: t("settings"), rows: settings });
  }
  const shortcuts = shortcutRows(info.shortcuts ?? [], (key) => tShortcuts(key));
  if (shortcuts.length > 0) {
    sections.push({
      title: t("keyboardAndMouse"),
      rows: shortcuts.map((row) => ({ term: row.keys.join(" "), text: row.title, keys: row.keys })),
    });
  }
  return { schemas, sections };
}

export type LoadedDocs = {
  info: PanelInfo;
  docs: PanelDocs;
  schemas: string[];
  /**
   * In display order: the panel's hand-written facts first, then what's generated from its
   * declarations (buttons, settings, keyboard and mouse). Schemas come last.
   */
  sections: Section[];
  /** Lower-cased text the search matches against. */
  haystack: string;
};

const useStyles = makeStyles()((theme) => ({
  paper: { height: "84vh", flexDirection: "row", overflow: "hidden" },
  nav: {
    width: 260,
    flexShrink: 0,
    display: "flex",
    flexDirection: "column",
    borderRight: `1px solid ${theme.palette.divider}`,
  },
  search: { padding: theme.spacing(2, 2, 1) },
  list: { overflowY: "auto", flex: 1 },
  main: { flex: 1, overflowY: "auto", padding: theme.spacing(2, 3, 3), position: "relative" },
  close: { position: "absolute", top: theme.spacing(1), right: theme.spacing(1) },
  intro: { margin: theme.spacing(1, 0, 1) },
  // One grid for the whole page, so terms line up across sections.
  grid: {
    display: "grid",
    gridTemplateColumns: "auto minmax(80px, max-content) 1fr",
    columnGap: theme.spacing(1.5),
    rowGap: theme.spacing(0.5),
    alignItems: "center",
  },
  // Clears the sticky jump bar when jumped to.
  sectionTitle: { gridColumn: "1 / -1", marginTop: theme.spacing(2), scrollMarginTop: 48 },
  groupTitle: { gridColumn: "2 / -1", marginTop: theme.spacing(1.5), fontWeight: 600 },
  fullRow: { gridColumn: "1 / -1" },
  // Stays visible while scrolling, so long pages (e.g. 3D settings) stay navigable.
  rowAnchor: { scrollMarginTop: 64 },
  hit: { display: "block", borderRadius: theme.shape.borderRadius },
  mark: {
    backgroundColor: "transparent",
    color: theme.palette.primary.main,
    fontWeight: 600,
  },
  jump: {
    position: "sticky",
    // Flush with the scroll container's top (its padding)
    top: theme.spacing(-2),
    zIndex: 1,
    display: "flex",
    flexWrap: "wrap",
    gap: theme.spacing(0.5),
    padding: theme.spacing(1, 0),
    backgroundColor: theme.palette.background.paper,
    backgroundImage: "inherit",
  },

  // On the page (not the dialog's paper), match the page's background.
  jumpPage: { backgroundColor: theme.palette.background.default, backgroundImage: "none" },
  chips: { display: "flex", flexWrap: "wrap", gap: theme.spacing(0.5) },
  chip: { fontFamily: customTypography.fontMonospace },
  term: { fontWeight: 600 },
  taskTitle: { alignSelf: "start" },
  activeStep: { color: theme.palette.primary.main },
  task: { marginBottom: theme.spacing(1) },
  showMe: { minWidth: 0, padding: theme.spacing(0, 0.5), marginLeft: theme.spacing(-0.5) },
  demoAnchor: { scrollMarginTop: 56 },
  // Text and demo side by side; the demo stays in view while the tasks scroll.
  wide: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.5fr)",
    gridTemplateAreas: `"head demo" "body demo"`,
    gridTemplateRows: "auto 1fr",
    columnGap: theme.spacing(4),
    alignItems: "start",
    [theme.breakpoints.down("lg")]: {
      gridTemplateColumns: "minmax(0, 1fr)",
      gridTemplateAreas: `"head" "demo" "body"`,
    },
  },
  head: { gridArea: "head" },
  body: { gridArea: "body" },
  demoAside: {
    gridArea: "demo",
    position: "sticky",
    top: theme.spacing(2),
    // Sticky makes a stacking context: above the page's bars, so the panel's fullscreen covers them.
    zIndex: theme.zIndex.appBar + 1,
    [theme.breakpoints.down("lg")]: { position: "static" },
  },
  steps: { margin: 0, paddingLeft: theme.spacing(2.5) },
  code: { fontFamily: customTypography.fontMonospace, fontSize: "0.9em" },
  kbd: {
    fontFamily: customTypography.fontMonospace,
    fontSize: theme.typography.caption.fontSize,
    whiteSpace: "nowrap",
    padding: theme.spacing(0, 0.75),
    marginRight: theme.spacing(0.5),
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: theme.shape.borderRadius,
  },
}));

// Loads the panel setup (mock player and layout) only for pages that have a demo.
const PanelDemoView = lazy(async () => await import("./PanelDemoView"));

const sectionId = (index: number) => `panel-guide-section-${index}`;

/** A row of a guide page: its section and its place in it. */
export type RowRef = { section: number; row: number };
const rowId = ({ section, row }: RowRef) => `panel-guide-row-${section}-${row}`;

/** A page or row that matches the search, with the text around the first match. */
export type SearchHit = {
  entry: LoadedDocs;
  /** The row; undefined for the page itself (its title or intro). */
  at: RowRef | undefined;
  /** Where the row is, e.g. `Settings › Legend › Position`; empty for the page. */
  place: string;
  before: string;
  match: string;
  after: string;
};

const SNIPPET_CHARS = 60;

/** `text` around the first search word in it, or undefined unless `label` + `text` hold every word. */
function snippet(
  label: string,
  markup: string,
  words: readonly string[],
): Pick<SearchHit, "before" | "match" | "after"> | undefined {
  const text = markup.replace(/\*\*|`/g, "");
  const lower = text.toLowerCase();
  if (!words.every((word) => `${label}\n${lower}`.toLowerCase().includes(word))) {
    return undefined;
  }
  const found = words.map((word) => lower.indexOf(word)).filter((index) => index >= 0);
  // Matched only by the label: show the text's start
  const start = found.length > 0 ? Math.min(...found) : 0;
  const length = words.find((word) => lower.startsWith(word, start))?.length ?? 0;
  // Cut at spaces, so the snippet starts and ends with whole words.
  let from = Math.max(0, start - SNIPPET_CHARS);
  if (from > 0) {
    const space = text.indexOf(" ", from);
    from = space >= 0 && space < start ? space + 1 : from;
  }
  let to = Math.min(text.length, start + length + SNIPPET_CHARS);
  if (to < text.length) {
    const space = text.lastIndexOf(" ", to);
    to = space > start + length ? space : to;
  }
  return {
    before: `${from > 0 ? "…" : ""}${text.slice(from, start)}`,
    match: text.slice(start, start + length),
    after: `${text.slice(start + length, to)}${to < text.length ? "…" : ""}`,
  };
}

/** The pages and rows holding every search word, in page order. */
export function searchHits(entries: readonly LoadedDocs[], words: readonly string[]): SearchHit[] {
  if (words.length === 0) {
    return [];
  }
  return entries.flatMap((entry) => {
    const page = snippet(entry.info.title, entry.docs.intro, words);
    const rows = entry.sections.flatMap((section, sectionIndex) =>
      section.rows.flatMap((row, rowIndex): SearchHit[] => {
        const found = snippet(row.term, row.text, words);
        return found
          ? [
              {
                entry,
                at: { section: sectionIndex, row: rowIndex },
                place: [section.title, row.group, row.term].filter(Boolean).join(" › "),
                ...found,
              },
            ]
          : [];
      }),
    );
    // The panel matches as a whole (e.g. a schema, or words spread over rows): list its page,
    // as the panel list does.
    const whole =
      page ??
      (rows.length === 0 && words.every((word) => entry.haystack.includes(word))
        ? { before: entry.docs.intro, match: "", after: "" }
        : undefined);
    return whole ? [{ entry, at: undefined, place: "", ...whole }, ...rows] : rows;
  });
}

/** Search hits across every panel's page; picking one opens its panel at that row. */
export function GuideSearchResults(props: {
  hits: readonly SearchHit[];
  onOpen: (hit: SearchHit) => void;
}): React.JSX.Element {
  const { classes } = useStyles();
  const { t } = useTranslation("panelToolbar");
  const { hits, onOpen } = props;
  return (
    <>
      <Typography variant="overline" color="text.secondary" component="h2">
        {t("searchResults", { count: hits.length })}
      </Typography>
      <List dense disablePadding>
        {hits.map((hit) => (
          <ListItemButton
            key={`${hit.entry.info.type}:${hit.at?.section}:${hit.at?.row}`}
            className={classes.hit}
            onClick={() => {
              onOpen(hit);
            }}
          >
            <Typography variant="body2" className={classes.term}>
              {hit.entry.info.title}
              <Typography component="span" variant="body2" color="text.secondary">
                {hit.place && ` · ${hit.place}`}
              </Typography>
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {hit.before}
              <mark className={classes.mark}>{hit.match}</mark>
              {hit.after}
            </Typography>
          </ListItemButton>
        ))}
      </List>
    </>
  );
}

/** Draws `**label**` bold and `` `path` `` as code; everything else as plain text. */
function InlineMarkup(props: { text: string }): React.JSX.Element {
  const { classes } = useStyles();
  // Captured delimiters land at odd indices.
  const parts = props.text.split(/(\*\*[^*]+\*\*|`[^`]+`)/);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 0 ? (
          part
        ) : part.startsWith("**") ? (
          <strong key={index}>{part.slice(2, -2)}</strong>
        ) : (
          <code key={index} className={classes.code}>
            {part.slice(1, -1)}
          </code>
        ),
      )}
    </>
  );
}

function SectionTitle(props: { title: string; id: string }): React.JSX.Element {
  const { classes } = useStyles();
  return (
    <Typography
      variant="overline"
      color="text.secondary"
      component="h3"
      id={props.id}
      className={classes.sectionTitle}
    >
      {props.title}
    </Typography>
  );
}

export function PanelDocsView(props: {
  entry: LoadedDocs;
  words: string[];
  /** Wide pages put the demo in a sticky column beside the text. */
  wide?: boolean;
  /** A row to scroll to and mark, e.g. a search hit. */
  focus?: RowRef;
}): React.JSX.Element {
  const { entry, words, wide = false, focus } = props;
  const { classes, cx } = useStyles();
  const { classes: highlight } = useHighlightStyles();
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    setHydrated(true);
  }, []);
  useEffect(() => {
    if (focus) {
      document
        .getElementById(rowId(focus))
        ?.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [focus]);
  const { t } = useTranslation("panelToolbar");
  const { info, schemas, sections } = entry;
  const demoRef = useRef<HTMLDivElement>(null);
  // The task the demo shows, if any.
  const [shown, setShown] = useState<DemoTask>();
  const [demoReady, setDemoReady] = useState(false);
  // Walks the shown task's steps once the demo is up, then stays on its result.
  useEffect(() => {
    if (!demoReady || shown == undefined || shown.step >= shown.steps.length) {
      return;
    }
    const timer = setTimeout(() => {
      setShown({ ...shown, step: shown.step + 1 });
    }, DEMO_STEP_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [shown, demoReady]);
  const titles = [...sections.map((section) => section.title)];
  if (schemas.length > 0) {
    titles.push(t("supportedSchemas"));
  }
  // The panel's height plus the playback bar's (78 px).
  const demoHeight = wide ? 540 : 360;
  const demoPlaceholder = <div style={{ height: demoHeight + 30 }} />;
  const demoView = entry.docs.demo != undefined && (
    <div ref={demoRef} className={wide ? classes.demoAside : classes.demoAnchor}>
      {/* The caption's height too, so nothing moves when the demo loads. */}
      {/* Mounted after hydration: a pre-rendered page has only the placeholder, the demo runs live. */}
      <Suspense fallback={demoPlaceholder}>
        {hydrated ? (
          <PanelDemoView
            info={info}
            load={entry.docs.demo}
            shown={shown}
            height={demoHeight}
            onReset={() => {
              setShown(undefined);
            }}
            onReady={() => {
              setDemoReady(true);
            }}
            hasSettings={entry.docs.settings != undefined}
          />
        ) : (
          demoPlaceholder
        )}
      </Suspense>
    </div>
  );
  const head = (
    <div className={classes.head}>
      <Typography variant="h4" component="h2" id="panel-guide-title">
        {info.title}
      </Typography>
      <Typography variant="body1" className={classes.intro}>
        {entry.docs.intro}
      </Typography>
    </div>
  );
  const body = (
    <div className={classes.body}>
      {titles.length > 2 && (
        <nav
          className={cx(classes.jump, wide && classes.jumpPage)}
          aria-label={t("panelGuideSections")}
        >
          {titles.map((title, index) => (
            <Chip
              key={title}
              size="small"
              variant="outlined"
              label={title}
              onClick={() => {
                document.getElementById(sectionId(index))?.scrollIntoView({ behavior: "smooth" });
              }}
            />
          ))}
        </nav>
      )}
      <div className={classes.grid}>
        {sections.map((section, sectionIndex) => (
          <Fragment key={section.title}>
            <SectionTitle title={section.title} id={sectionId(sectionIndex)} />
            {section.rows.map(({ term, text, button, keys, group, steps, demo, intro }, index) => {
              const hit =
                focus?.section === sectionIndex && focus.row === index
                  ? highlight.highlighted
                  : undefined;
              return (
                // Merged settings nodes can repeat a label (e.g. two "Scale" fields).
                <Fragment key={`${index}:${term}`}>
                  {group != undefined && group !== section.rows[index - 1]?.group && (
                    <Typography
                      variant="body2"
                      color="primary"
                      component="h4"
                      className={classes.groupTitle}
                    >
                      {group}
                    </Typography>
                  )}
                  <span
                    id={rowId({ section: sectionIndex, row: index })}
                    className={classes.rowAnchor}
                  >
                    {button && <PanelButtonPreview button={button} />}
                  </span>
                  {keys != undefined ? (
                    <span className={hit}>
                      {keys.map((key) => (
                        // Key names depend on the platform (⌥ or Alt), which a pre-rendered page
                        // can't know: keep the server's text while hydrating, then remount.
                        <kbd
                          key={`${key}:${hydrated}`}
                          className={classes.kbd}
                          suppressHydrationWarning
                        >
                          {key}
                        </kbd>
                      ))}
                    </span>
                  ) : (
                    <span className={cx(steps != undefined && classes.taskTitle, hit)}>
                      <Typography variant="body2" className={classes.term}>
                        {term}
                      </Typography>
                      {demo != undefined && entry.docs.demo != undefined && (
                        <Button
                          size="small"
                          className={classes.showMe}
                          onClick={() => {
                            setShown({
                              title: term,
                              config: demo,
                              steps: steps ?? [],
                              step: 0,
                              run: (shown?.run ?? 0) + 1,
                            });
                            demoRef.current?.scrollIntoView({
                              behavior: "smooth",
                              block: "nearest",
                            });
                          }}
                        >
                          {t("showMe")}
                        </Button>
                      )}
                    </span>
                  )}
                  {steps != undefined ? (
                    <div className={cx(classes.task, hit)}>
                      {intro != undefined && (
                        <Typography variant="body2" color="text.secondary">
                          <InlineMarkup text={intro} />
                        </Typography>
                      )}
                      <ol className={classes.steps}>
                        {steps.map((step, stepIndex) => (
                          <Typography
                            key={stepIndex}
                            component="li"
                            variant="body2"
                            className={
                              shown?.title === term && shown.step === stepIndex
                                ? classes.activeStep
                                : undefined
                            }
                          >
                            <InlineMarkup text={step} />
                          </Typography>
                        ))}
                      </ol>
                    </div>
                  ) : (
                    <Typography variant="body2" color="text.secondary" className={hit}>
                      <InlineMarkup text={text} />
                    </Typography>
                  )}
                </Fragment>
              );
            })}
          </Fragment>
        ))}
        {schemas.length > 0 && (
          <>
            <SectionTitle title={t("supportedSchemas")} id={sectionId(sections.length)} />
            <div className={`${classes.fullRow} ${classes.chips}`}>
              {schemas.map((schema) => (
                <Chip
                  key={schema}
                  size="small"
                  label={schema}
                  className={classes.chip}
                  color={
                    words.some((word) => schema.toLowerCase().includes(word))
                      ? "primary"
                      : "default"
                  }
                />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
  return (
    <div className={wide && demoView !== false ? classes.wide : undefined}>
      {head}
      {demoView}
      {body}
    </div>
  );
}

/** Loads every panel's docs, so search also finds panels by schema. */
export async function loadPanelDocs(
  panels: readonly PanelInfo[],
  { t, tButtons, tShortcuts }: DocsTranslations,
): Promise<LoadedDocs[]> {
  const withDocs = panels.filter((info) => info.docs != undefined);
  // One panel's broken docs (e.g. a stale chunk after a deploy) must not hide the others.
  const results = await Promise.allSettled(
    withDocs.map(async (info): Promise<LoadedDocs> => {
      const docs = (await info.docs!()).default;
      const { schemas, sections } = docSections(info, docs, { t, tButtons, tShortcuts });
      const haystack = [
        info.title,
        docs.intro,
        ...schemas,
        ...sections.flatMap((section) => [
          section.title,
          ...section.rows.flatMap((row) => [row.term, row.text]),
        ]),
      ]
        .join("\n")
        .toLowerCase();
      return { info, docs, schemas, sections, haystack };
    }),
  );
  return results.flatMap((result, index) => {
    if (result.status === "fulfilled") {
      return [result.value];
    }
    log.error(`Failed to load docs for ${withDocs[index]?.type}`, result.reason);
    return [];
  });
}

/** The search words and the listed (not hidden) panels they match. */
export function useGuideSearch(entries: readonly LoadedDocs[]): {
  query: string;
  setQuery: (query: string) => void;
  words: string[];
  visible: LoadedDocs[];
} {
  const [query, setQuery] = useState("");
  const words = useMemo(() => query.toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const visible = useMemo(
    () =>
      entries.filter(
        (entry) =>
          entry.info.hidden !== true && words.every((word) => entry.haystack.includes(word)),
      ),
    [entries, words],
  );
  return { query, setQuery, words, visible };
}

export function GuideSearchField(props: {
  query: string;
  setQuery: (query: string) => void;
  className?: string;
  autoFocus?: boolean;
}): React.JSX.Element {
  const { t } = useTranslation("panelToolbar");
  return (
    <TextField
      className={props.className}
      autoFocus={props.autoFocus}
      size="small"
      type="search"
      placeholder={t("searchPanelGuide")}
      value={props.query}
      onChange={(event) => {
        props.setQuery(event.target.value);
      }}
      slotProps={{ htmlInput: { "aria-label": t("searchPanelGuide"), spellCheck: false } }}
    />
  );
}

/** The panels to pick from; with `linkTo`, each is a link (pre-rendered pages). */
export function GuideList(props: {
  visible: readonly LoadedDocs[];
  selected: LoadedDocs | undefined;
  onSelect: (entry: LoadedDocs, event: React.MouseEvent) => void;
  linkTo?: (entry: LoadedDocs) => string;
  showEmpty: boolean;
}): React.JSX.Element {
  const { classes } = useStyles();
  const { t } = useTranslation("panelToolbar");
  const { visible, selected, onSelect, linkTo, showEmpty } = props;
  return (
    <List dense className={classes.list}>
      {visible.map((entry) => (
        <ListItemButton
          key={entry.info.type}
          selected={entry === selected}
          {...(linkTo ? { component: "a", href: linkTo(entry) } : {})}
          onClick={(event: React.MouseEvent) => {
            onSelect(entry, event);
          }}
        >
          <ListItemText primary={entry.info.title} />
        </ListItemButton>
      ))}
      {showEmpty && visible.length === 0 && (
        <ListItemText className={classes.search} secondary={t("noPanelsFound")} />
      )}
    </List>
  );
}

export function PanelGuideDialog(): React.JSX.Element {
  const { classes } = useStyles();
  const { t } = useTranslation("panelToolbar");
  const { t: tButtons } = useTranslation("panelButtons");
  const { t: tShortcuts } = useTranslation("keyboardShortcuts");
  const hide = usePanelGuideStore((state) => state.hide);
  const show = usePanelGuideStore((state) => state.show);
  const selectedType = usePanelGuideStore((state) => state.panelType);
  const panelCatalog = usePanelCatalog();

  const loaded = useAsync(
    async () => await loadPanelDocs(panelCatalog.getPanels(), { t, tButtons, tShortcuts }),
    [panelCatalog, t, tButtons, tShortcuts],
  );
  const entries = useMemo(() => loaded.value ?? [], [loaded.value]);
  const { query, setQuery, words, visible } = useGuideSearch(entries);
  const hits = useMemo(() => searchHits(visible, words), [visible, words]);
  const [focus, setFocus] = useState<RowRef>();

  // A hidden alias (e.g. a legacy panel type) is selectable but not listed.
  const selected =
    entries.find((entry) => entry.info.type === selectedType) ??
    entries.find((entry) => entry.info.hidden !== true);

  return (
    <Dialog
      open
      onClose={hide}
      fullWidth
      maxWidth="lg"
      classes={{ paper: classes.paper }}
      aria-labelledby="panel-guide-title"
    >
      <nav className={classes.nav} aria-label={t("panelGuide")}>
        <GuideSearchField className={classes.search} autoFocus query={query} setQuery={setQuery} />
        <GuideList
          visible={visible}
          selected={selected}
          showEmpty={loaded.value != undefined}
          onSelect={(entry) => {
            show(entry.info.type);
            setFocus(undefined);
            setQuery("");
          }}
        />
      </nav>
      {/* Keyed so switching panels starts at the top. */}
      <main key={selected?.info.type} className={classes.main}>
        <IconButton className={classes.close} onClick={hide} aria-label={t("close")}>
          <CloseIcon />
        </IconButton>
        {loaded.loading && <LinearProgress />}
        {loaded.error && <Typography color="error">{loaded.error.message}</Typography>}
        {words.length > 0 ? (
          <GuideSearchResults
            hits={hits}
            onOpen={(hit) => {
              show(hit.entry.info.type);
              setFocus(hit.at);
              setQuery("");
            }}
          />
        ) : (
          selected && (
            <PanelDocsView key={selected.info.type} entry={selected} words={words} focus={focus} />
          )
        )}
      </main>
    </Dialog>
  );
}
