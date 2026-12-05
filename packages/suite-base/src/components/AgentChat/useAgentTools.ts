// SPDX-License-Identifier: MPL-2.0

import { useContext, useEffect, useMemo, useRef } from "react";

import {
  useMessagePipelineGetter,
  useMessagePipelineSubscribe,
} from "@lichtblick/suite-base/components/MessagePipeline";
import { useSettingsHighlight } from "@lichtblick/suite-base/components/SettingsTreeEditor/settingsHighlight";
import {
  useCurrentLayoutActions,
  useSelectedPanels,
} from "@lichtblick/suite-base/context/CurrentLayoutContext";
import { useLayoutManager } from "@lichtblick/suite-base/context/LayoutManagerContext";
import { usePanelCatalog } from "@lichtblick/suite-base/context/PanelCatalogContext";
import { PanelStateContext } from "@lichtblick/suite-base/context/PanelStateContext";
import { useUserScriptState } from "@lichtblick/suite-base/context/UserScriptStateContext";
import { useWorkspaceActions } from "@lichtblick/suite-base/context/Workspace/useWorkspaceActions";

import { createHealthTool } from "./healthTool";
import { createLayoutTools } from "./layoutTools";
import { createTfTools } from "./tfTool";
import { AgentTool, createAgentTools } from "./tools";

/** Every tool the agent has, for the in-app chat and for browser agents (WebMCP). */
export function useAgentTools({ vision }: { vision: boolean }): AgentTool[] {
  const getPipeline = useMessagePipelineGetter();
  const subscribePipeline = useMessagePipelineSubscribe();
  const layoutActions = useCurrentLayoutActions();
  const panelCatalog = usePanelCatalog();
  const layoutManager = useLayoutManager();
  const panelState = useContext(PanelStateContext);
  const { setSelectedPanelIds } = useSelectedPanels();
  const { openPanelSettings } = useWorkspaceActions();
  const scriptStates = useUserScriptState((store) => store.state.scriptStates);
  const scriptStatesRef = useRef(scriptStates);
  useEffect(() => {
    scriptStatesRef.current = scriptStates;
  }, [scriptStates]);
  return useMemo(
    () => [
      ...createAgentTools(getPipeline),
      createHealthTool(getPipeline),
      ...createTfTools(getPipeline, layoutActions),
      ...createLayoutTools({
        actions: layoutActions,
        panelCatalog,
        getPipeline,
        subscribePipeline,
        layoutManager,
        getScriptDiagnostics: (id) => scriptStatesRef.current[id]?.diagnostics,
        vision,
        getSettingsTree: (id) => panelState?.getState().settingsTrees[id],
        showSetting: (id, path) => {
          setSelectedPanelIds([id]);
          openPanelSettings();
          useSettingsHighlight.getState().show(id, path);
        },
      }),
    ],
    [
      getPipeline,
      layoutActions,
      layoutManager,
      openPanelSettings,
      panelCatalog,
      panelState,
      setSelectedPanelIds,
      subscribePipeline,
      vision,
    ],
  );
}
