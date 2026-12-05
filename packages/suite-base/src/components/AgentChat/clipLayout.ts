// SPDX-License-Identifier: MPL-2.0

/**
 * The sizes a clip comes in. Fixed, so a clip shares well whatever size the panels have on
 * screen: 16:9 for screens, slides and chat apps; 9:16 for phones and stories; 1:1 for feeds,
 * which look right on phones and desktops; 4:3 for camera images, which are often 4:3.
 * Even sizes, which H.264 needs.
 */
export const CLIP_FORMATS = {
  "16:9": { width: 1280, height: 720 },
  "9:16": { width: 720, height: 1280 },
  "1:1": { width: 1080, height: 1080 },
  "4:3": { width: 1024, height: 768 },
} as const;
export type ClipFormat = keyof typeof CLIP_FORMATS;
export const CLIP_FORMAT_NAMES = Object.keys(CLIP_FORMATS) as ClipFormat[];

/** vertical: panels stacked top to bottom; horizontal: side by side, left to right. */
export const CLIP_ARRANGEMENTS = ["vertical", "horizontal"] as const;
export type ClipArrangement = (typeof CLIP_ARRANGEMENTS)[number];

/** Each panel gets at least this many pixels along the stacking direction, to stay readable. */
const MIN_PANEL_PX = 320;

export type Rect = { x: number; y: number; width: number; height: number };

/**
 * A panel in a clip: one of the layout, or one made just for the clip from paths, the way
 * open_in_panel makes one, which never enters the layout.
 */
export type ClipPanel =
  | { panelId: string }
  | { paths: string[]; panelType?: string; title?: string };

export type ClipRequest = {
  format: ClipFormat;
  arrangement: ClipArrangement;
  panels: ClipPanel[];
};

/** What is recorded: panels on screen, by id. */
export type ClipStage = Omit<ClipRequest, "panels"> & { panelIds: string[] };

/** Portrait and square stack (camera above its data); landscape goes side by side. */
export function defaultArrangement(format: ClipFormat): ClipArrangement {
  const { width, height } = CLIP_FORMATS[format];
  return width > height ? "horizontal" : "vertical";
}

export function maxPanels(format: ClipFormat, arrangement: ClipArrangement): number {
  const { width, height } = CLIP_FORMATS[format];
  return Math.floor((arrangement === "vertical" ? height : width) / MIN_PANEL_PX);
}

/** Equal slots, in order, as fractions of the frame. */
export function clipSlots(count: number, arrangement: ClipArrangement): Rect[] {
  return Array.from({ length: count }, (_, i) =>
    arrangement === "vertical"
      ? { x: 0, y: i / count, width: 1, height: 1 / count }
      : { x: i / count, y: 0, width: 1 / count, height: 1 },
  );
}

/** The largest `width`×`height` box that fits in `bounds`, at most `max` times the size, centered. */
export function fitRect(
  { width, height }: { width: number; height: number },
  bounds: Rect,
  max = Infinity,
): Rect {
  const scale = Math.min(bounds.width / width, bounds.height / height, max);
  const fitted = { width: Math.round(width * scale), height: Math.round(height * scale) };
  return {
    x: Math.round(bounds.x + (bounds.width - fitted.width) / 2),
    y: Math.round(bounds.y + (bounds.height - fitted.height) / 2),
    ...fitted,
  };
}

/** "9x16", " 9/16 " and "9:16" are the same format. */
function normalizeFormat(value: string): string {
  return value.trim().replace(/[x/]/i, ":");
}

/**
 * record_clip's panels, format and arrangement, checked against the panels in the layout. Throws
 * an error that says what is allowed, so nothing is recorded from a bad call.
 */
export function parseClipRequest(
  input: Record<string, unknown>,
  layoutPanelIds: readonly string[],
): ClipRequest {
  const formatInput = input.format ?? "16:9";
  const format = (
    typeof formatInput === "string" ? normalizeFormat(formatInput) : ""
  ) as ClipFormat;
  if (!Object.hasOwn(CLIP_FORMATS, format)) {
    throw new Error(
      `Unknown format ${JSON.stringify(formatInput)}. Use one of: ${CLIP_FORMAT_NAMES.map((name) => `"${name}" (${CLIP_FORMATS[name].width}×${CLIP_FORMATS[name].height})`).join(", ")}.`,
    );
  }

  const arrangement = (input.arrangement ?? defaultArrangement(format)) as ClipArrangement;
  if (!CLIP_ARRANGEMENTS.includes(arrangement)) {
    throw new Error(
      `Unknown arrangement ${JSON.stringify(input.arrangement)}. Use "vertical" (top to bottom) or "horizontal" (side by side).`,
    );
  }

  const panels = parseClipPanels(input);
  const ids = panels.flatMap((panel) => ("panelId" in panel ? [panel.panelId] : []));
  for (const id of ids) {
    if (!layoutPanelIds.includes(id)) {
      throw new Error(`No panel ${id} in the layout. get_layout lists the panel ids.`);
    }
  }
  if (new Set(ids).size !== ids.length) {
    throw new Error("The clip lists a panel twice; list each once");
  }
  const max = maxPanels(format, arrangement);
  if (panels.length > max) {
    const other: ClipArrangement = arrangement === "vertical" ? "horizontal" : "vertical";
    throw new Error(
      `A ${format} clip fits at most ${max} panels ${arrangement === "vertical" ? "stacked" : "side by side"} (${maxPanels(format, other)} ${other}). Pass fewer panels, another arrangement or another format.`,
    );
  }
  return { format, arrangement, panels };
}

const PANELS_HELP =
  'List the clip\'s panels in panels, each {"panel_id": "Image!a1"} for a panel of the layout or {"paths": ["/topic"], "panel_type"?, "title"?} for one made just for the clip.';

/** panels, else panel_ids (or the old panel_id), as small models write them. */
function parseClipPanels(input: Record<string, unknown>): ClipPanel[] {
  if (input.panels != undefined && (input.panel_ids ?? input.panel_id) != undefined) {
    throw new Error(`Pass panels only. ${PANELS_HELP}`);
  }
  const written = input.panels ?? input.panel_ids ?? input.panel_id;
  // One panel on its own, not in a list.
  const list = Array.isArray(written) ? (written as unknown[]) : [written];
  if (written == undefined || list.length === 0) {
    throw new Error(PANELS_HELP);
  }
  return list.map((item): ClipPanel => {
    if (typeof item === "string" && item !== "") {
      return { panelId: item };
    }
    const panel = (item ?? {}) as Record<string, unknown>;
    if (typeof panel.panel_id === "string" && panel.panel_id !== "" && panel.paths == undefined) {
      return { panelId: panel.panel_id };
    }
    const paths = typeof panel.paths === "string" ? [panel.paths] : panel.paths;
    if (
      !Array.isArray(paths) ||
      paths.length === 0 ||
      !paths.every((path) => typeof path === "string" && path !== "")
    ) {
      throw new Error(`${JSON.stringify(item)} is not a panel. ${PANELS_HELP}`);
    }
    const text = (key: string) => {
      const value = panel[key];
      return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
    };
    return { paths, panelType: text("panel_type"), title: text("title") };
  });
}
