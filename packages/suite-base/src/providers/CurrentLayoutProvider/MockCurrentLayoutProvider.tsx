// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { useCallback, useMemo, useRef, useState } from "react";

import { useShallowMemo } from "@digitalis/hooks";
import CurrentLayoutContext, {
  ICurrentLayout,
  LayoutID,
  LayoutState,
  SelectedLayout,
} from "@digitalis/suite-base/context/CurrentLayoutContext";
import {
  LayoutData,
  PanelsActions,
} from "@digitalis/suite-base/context/CurrentLayoutContext/actions";
import type { HistorySnapshot } from "@digitalis/suite-base/providers/CurrentLayoutProvider/layoutHistory";
import panelsReducer, {
  defaultPlaybackConfig,
} from "@digitalis/suite-base/providers/CurrentLayoutProvider/reducers";

/**
 * An alternative implementation of CurrentLayoutProvider, which performs actions synchronously,
 * keeps the layout in memory only and doesn't require a LayoutManager: for tests, and for panels
 * that must not enter the user's layout (the agent's clip panels).
 */
/** One object, so useSyncExternalStore sees an unchanged snapshot. */
const EMPTY_LAYOUT_HISTORY: HistorySnapshot = { entries: [], index: -1 };

export default function MockCurrentLayoutProvider({
  children,
  initialState,
  onAction,
}: React.PropsWithChildren<{
  initialState?: Partial<LayoutData>;
  onAction?: (action: PanelsActions) => void;
}>): React.JSX.Element {
  const layoutStateListeners = useRef(new Set<(_: LayoutState) => void>());
  const addLayoutStateListener = useCallback((listener: (_: LayoutState) => void) => {
    layoutStateListeners.current.add(listener);
  }, []);
  const removeLayoutStateListener = useCallback((listener: (_: LayoutState) => void) => {
    layoutStateListeners.current.delete(listener);
  }, []);

  const [layoutState, setLayoutStateInternal] = useState<LayoutState>({
    selectedLayout: {
      id: "mock-layout" as LayoutID,
      data: {
        configById: {},
        globalVariables: {},
        userNodes: {},
        playbackConfig: defaultPlaybackConfig,
        ...initialState,
      },
    },
  });
  const layoutStateRef = useRef(layoutState);
  const setLayoutState = useCallback((newState: LayoutState) => {
    setLayoutStateInternal(newState);

    // listeners rely on being able to getCurrentLayoutState() inside effects that may run before we re-render
    layoutStateRef.current = newState;

    for (const listener of [...layoutStateListeners.current]) {
      listener(newState);
    }
  }, []);

  const setCurrentLayout = useCallback(
    (newLayout: SelectedLayout | undefined) => {
      setLayoutState({
        selectedLayout: {
          data: newLayout?.data,
          id: "mock-id" as LayoutID,
          edited: newLayout?.edited,
          name: newLayout?.name,
        },
      });
    },
    [setLayoutState],
  );

  const updateSharedPanelState = useCallback<ICurrentLayout["actions"]["updateSharedPanelState"]>(
    (type, newSharedState) => {
      setLayoutState({
        ...layoutStateRef.current,
        sharedPanelState: { ...layoutStateRef.current.sharedPanelState, [type]: newSharedState },
      });
    },
    [setLayoutState],
  );

  const performAction = useCallback(
    (action: PanelsActions) => {
      onAction?.(action);
      setLayoutState({
        ...layoutStateRef.current,
        selectedLayout: {
          ...layoutStateRef.current.selectedLayout,
          id: layoutStateRef.current.selectedLayout?.id ?? ("mock-id" as LayoutID),
          data: layoutStateRef.current.selectedLayout?.data
            ? panelsReducer(layoutStateRef.current.selectedLayout.data, action)
            : undefined,
        },
      });
    },
    [onAction, setLayoutState],
  );

  const actions: ICurrentLayout["actions"] = useMemo(
    () => ({
      setSelectedLayoutId: () => {
        throw new Error("Not implemented in MockCurrentLayoutProvider");
      },
      getCurrentLayoutState: () => layoutStateRef.current,

      setCurrentLayout,
      updateSharedPanelState,

      savePanelConfigs: (payload) => {
        performAction({ type: "SAVE_PANEL_CONFIGS", payload });
      },
      updatePanelConfigs: (panelType, perPanelFunc) => {
        performAction({ type: "SAVE_FULL_PANEL_CONFIG", payload: { panelType, perPanelFunc } });
      },
      changePanelLayout: (payload) => {
        performAction({ type: "CHANGE_PANEL_LAYOUT", payload });
      },
      overwriteGlobalVariables: (payload) => {
        performAction({ type: "OVERWRITE_GLOBAL_DATA", payload });
      },
      setGlobalVariables: (payload) => {
        performAction({ type: "SET_GLOBAL_DATA", payload });
      },
      setUserScripts: (payload) => {
        performAction({ type: "SET_USER_NODES", payload });
      },
      setPlaybackConfig: (payload) => {
        performAction({ type: "SET_PLAYBACK_CONFIG", payload });
      },
      closePanel: (payload) => {
        performAction({ type: "CLOSE_PANEL", payload });
      },
      splitPanel: (payload) => {
        performAction({ type: "SPLIT_PANEL", payload });
      },
      swapPanel: (payload) => {
        performAction({ type: "SWAP_PANEL", payload });
      },
      addPanel: (payload) => {
        performAction({ type: "ADD_PANEL", payload });
      },
      groupPanels: (payload) => {
        performAction({ type: "GROUP_PANELS", payload });
      },
      undoLayoutChange: () => {},
      redoLayoutChange: () => {},
      reopenClosedPanel: () => {},
      goToLayoutHistory: () => {},
      getLayoutHistory: () => EMPTY_LAYOUT_HISTORY,
      subscribeLayoutHistory: () => () => {},
    }),
    [performAction, setCurrentLayout, updateSharedPanelState],
  );

  const selectedPanelIds = useRef<readonly string[]>([]);
  const selectedPanelIdsListeners = useRef(new Set<(_: readonly string[]) => void>());
  const value: ICurrentLayout = useShallowMemo({
    addLayoutStateListener,
    removeLayoutStateListener,
    addSelectedPanelIdsListener: useCallback((listener: (_: readonly string[]) => void) => {
      selectedPanelIdsListeners.current.add(listener);
    }, []),
    removeSelectedPanelIdsListener: useCallback((listener: (_: readonly string[]) => void) => {
      selectedPanelIdsListeners.current.delete(listener);
    }, []),
    getSelectedPanelIds: useCallback(() => selectedPanelIds.current, []),
    setSelectedPanelIds: useCallback<ICurrentLayout["setSelectedPanelIds"]>((ids) => {
      selectedPanelIds.current = typeof ids === "function" ? ids(selectedPanelIds.current) : ids;
      for (const listener of [...selectedPanelIdsListeners.current]) {
        listener(selectedPanelIds.current);
      }
    }, []),
    actions,
  });
  return <CurrentLayoutContext.Provider value={value}>{children}</CurrentLayoutContext.Provider>;
}
