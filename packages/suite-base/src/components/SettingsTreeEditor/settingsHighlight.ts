// SPDX-License-Identifier: MPL-2.0

import { alpha } from "@mui/material";
import { createContext, useContext } from "react";
import { keyframes } from "tss-react";
import { makeStyles } from "tss-react/mui";
import { create } from "zustand";

import type { Immutable, SettingsTree } from "@digitalis/suite";

/** How long a highlighted settings row stays marked. */
export const HIGHLIGHT_MS = 4000;

let clearTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * A settings row to point the user at ("here you can change …"): the panel's settings open
 * there, scroll to the row and mark it for a few seconds. Set by the agent's show_setting.
 */
export const useSettingsHighlight = create<{
  panelId: string | undefined;
  path: readonly string[] | undefined;
  show: (panelId: string, path: readonly string[]) => void;
}>()((set) => ({
  panelId: undefined,
  path: undefined,
  show: (panelId, path) => {
    clearTimeout(clearTimer);
    set({ panelId, path });
    clearTimer = setTimeout(() => {
      set({ panelId: undefined, path: undefined });
    }, HIGHLIGHT_MS);
  },
}));

/** Pulses the row's background in the primary color, so it is found at a glance. */
export const useHighlightStyles = makeStyles()((theme) => ({
  // Used by the field and node rows.
  // eslint-disable-next-line tss-unused-classes/unused-classes
  highlighted: {
    animation: `${keyframes`
      0%, 100% { background-color: transparent; }
      50% { background-color: ${alpha(theme.palette.primary.main, 0.25)}; box-shadow: inset 2px 0 ${theme.palette.primary.main}; }
    `} 1s ease-in-out ${HIGHLIGHT_MS / 1000}`,
  },
}));

/**
 * The highlighted path of the tree being edited: PanelSettings provides it only for the panel the
 * highlight is for, so rows with the same path in other trees never match.
 */
export const SettingsHighlightContext = createContext<readonly string[] | undefined>(undefined);

/**
 * Picks the row to highlight from the panel's current tree, for a host that points at rows by
 * label rather than path (the panel guide's demo steps). The store above wins when it is set.
 */
export const SettingsHighlightPickerContext = createContext<
  ((nodes: Immutable<SettingsTree["nodes"]>) => readonly string[] | undefined) | undefined
>(undefined);

/** Whether the row at `path` is the highlighted one. */
export function useIsHighlighted(path: readonly string[]): boolean {
  const highlighted = useContext(SettingsHighlightContext);
  return (
    highlighted != undefined &&
    highlighted.length === path.length &&
    highlighted.every((key, index) => key === path[index])
  );
}

/**
 * Centers `element` in the settings tree's own scroll container. Unlike `scrollIntoView` it
 * leaves outer scroll containers alone, e.g. the panel guide page around a demo's settings.
 * Centered, so the sticky search field above the tree doesn't cover the row.
 * ponytail: only the nearest scroll container moves; a row hidden inside nested scrollers stays
 * hidden. Walk every scrolling ancestor if settings ever nest scroll areas.
 */
export function scrollSettingsRowIntoView(element: HTMLElement, behavior: ScrollBehavior): void {
  let container = element.parentElement;
  while (container && !/auto|scroll/.test(getComputedStyle(container).overflowY)) {
    container = container.parentElement;
  }
  if (!container) {
    return;
  }
  const row = element.getBoundingClientRect();
  const box = container.getBoundingClientRect();
  container.scrollTo({
    top: container.scrollTop + row.top - box.top - (box.height - row.height) / 2,
    behavior,
  });
}
