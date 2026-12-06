// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/
//
// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2018-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import { useTheme } from "@mui/material";
import { TFunction } from "i18next";
import { ComponentProps, ReactNode, useLayoutEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { useShallowMemo } from "@digitalis/hooks";
import {
  MessageEvent,
  ParameterValue,
  RegisterMessageConverterArgs,
  SettingsTree,
} from "@digitalis/suite";
import MockMessagePipelineProvider from "@digitalis/suite-base/components/MessagePipeline/MockMessagePipelineProvider";
import SettingsTreeEditor from "@digitalis/suite-base/components/SettingsTreeEditor";
import AppConfigurationContext from "@digitalis/suite-base/context/AppConfigurationContext";
import { useCurrentLayoutActions } from "@digitalis/suite-base/context/CurrentLayoutContext";
import { PanelsActions } from "@digitalis/suite-base/context/CurrentLayoutContext/actions";
import PanelCatalogContext, {
  PanelCatalog,
} from "@digitalis/suite-base/context/PanelCatalogContext";
import {
  PanelStateStore,
  usePanelStateStore,
} from "@digitalis/suite-base/context/PanelStateContext";
import {
  UserScriptStateProvider,
  UserScriptStore,
  useUserScriptState,
} from "@digitalis/suite-base/context/UserScriptStateContext";
import { GlobalVariables } from "@digitalis/suite-base/hooks/useGlobalVariables";
import * as panels from "@digitalis/suite-base/panels";
import { Diagnostic, UserScriptLog } from "@digitalis/suite-base/players/UserScriptPlayer/types";
import {
  AdvertiseOptions,
  PlayerPresence,
  PlayerStateActiveData,
  Progress,
  PublishPayload,
  Topic,
} from "@digitalis/suite-base/players/types";
import AlertsContextProvider from "@digitalis/suite-base/providers/AlertsContextProvider";
import MockCurrentLayoutProvider from "@digitalis/suite-base/providers/CurrentLayoutProvider/MockCurrentLayoutProvider";
import ExtensionCatalogProvider from "@digitalis/suite-base/providers/ExtensionCatalogProvider/ExtensionCatalogProvider";
import { PanelStateContextProvider } from "@digitalis/suite-base/providers/PanelStateContextProvider";
import TimelineInteractionStateProvider from "@digitalis/suite-base/providers/TimelineInteractionStateProvider";
import WorkspaceContextProvider from "@digitalis/suite-base/providers/WorkspaceContextProvider";
import ThemeProvider from "@digitalis/suite-base/theme/ThemeProvider";
import { RosDatatypes } from "@digitalis/suite-base/types/RosDatatypes";
import { LayoutNode } from "@digitalis/suite-base/types/layouts";
import { SavedProps, UserScripts } from "@digitalis/suite-base/types/panels";

function noop() {}

type Frame = {
  [topic: string]: MessageEvent[];
};

export type Fixture = {
  frame?: Frame;
  topics?: Topic[];
  capabilities?: string[];
  presence?: PlayerPresence;
  profile?: string;
  /** Do not include `messages` in player `activeData`.
   * Use `frame` instead, as it will populate player `activeData` automatically as necessary.
   */
  activeData?: Omit<Partial<PlayerStateActiveData>, "messages">;
  progress?: Progress;
  datatypes?: RosDatatypes;
  globalVariables?: GlobalVariables;
  layout?: LayoutNode;
  userScripts?: UserScripts;
  userScriptDiagnostics?: { [scriptId: string]: readonly Diagnostic[] };
  userScriptLogs?: { [scriptId: string]: readonly UserScriptLog[] };
  userScriptRosLib?: string;
  savedProps?: SavedProps;
  publish?: (request: PublishPayload) => void;
  setPublishers?: (publisherId: string, advertisements: AdvertiseOptions[]) => void;
  setSubscriptions?: ComponentProps<typeof MockMessagePipelineProvider>["setSubscriptions"];
  setParameter?: (key: string, value: ParameterValue) => void;
  fetchAsset?: ComponentProps<typeof MockMessagePipelineProvider>["fetchAsset"];
  callService?: (service: string, request: unknown) => Promise<unknown>;
  messageConverters?: readonly RegisterMessageConverterArgs<unknown>[];
  panelState?: Partial<PanelStateStore>;
};

type UnconnectedProps = {
  children: React.ReactNode;
  fixture?: Fixture;
  includeSettings?: boolean;
  settingsWidth?: number;
  panelCatalog?: PanelCatalog;
  pauseFrame?: ComponentProps<typeof MockMessagePipelineProvider>["pauseFrame"];
  style?: React.CSSProperties;
  // Needed for functionality not in React.CSSProperties, like child selectors: "& > *"
  className?: string;
};

function makeMockPanelCatalog(t: TFunction<"panels">): PanelCatalog {
  const allPanels = [...panels.getBuiltin(t)];

  const visiblePanels = [...panels.getBuiltin(t)];

  return {
    getPanels() {
      return visiblePanels;
    },
    getPanelByType(type: string) {
      return allPanels.find((panel) => panel.type === type);
    },
  };
}

export function triggerWheel(target: HTMLElement, deltaX: number): void {
  const event = new WheelEvent("wheel", { deltaX, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
}

const EmptyTree: SettingsTree = {
  actionHandler: () => undefined,
  nodes: {},
};

function PanelWrapper({
  children,
  includeSettings = false,
  settingsWidth,
}: {
  children?: ReactNode;
  includeSettings?: boolean;
  settingsWidth?: number;
}): React.JSX.Element {
  const settings = usePanelStateStore((store) => {
    const trees = Object.values(store.settingsTrees);
    if (trees.length > 1) {
      throw new Error(
        `includeSettings requires there to be at most 1 panel, found ${trees.length}`,
      );
    }
    return trees[0] ?? EmptyTree;
  });

  return (
    <>
      {includeSettings && (
        <div style={{ overflow: "auto", width: settingsWidth }}>
          <SettingsTreeEditor variant="panel" settings={settings} />
        </div>
      )}
      {children}
    </>
  );
}

const defaultFetchAsset: ComponentProps<typeof MockMessagePipelineProvider>["fetchAsset"] = async (
  uri,
  options,
) => {
  const response = await fetch(uri, options);
  return {
    uri,
    data: new Uint8Array(await response.arrayBuffer()),
    mediaType: response.headers.get("content-type") ?? undefined,
  };
};

const selectUserScriptActions = (store: UserScriptStore) => store.actions;

function UnconnectedPanelSetup(props: UnconnectedProps): React.JSX.Element | null {
  const { t } = useTranslation("panels");
  const mockPanelCatalog = useMemo(
    () => props.panelCatalog ?? makeMockPanelCatalog(t),
    [props.panelCatalog, t],
  );
  const [mockAppConfiguration] = useState(() => ({
    get() {
      return undefined;
    },
    async set() {},
    addChangeListener() {},
    removeChangeListener() {},
  }));

  const actions = useCurrentLayoutActions();
  const { setUserScriptDiagnostics, addUserScriptLogs, setUserScriptRosLib } =
    useUserScriptState(selectUserScriptActions);
  const userScriptActions = useShallowMemo({
    setUserScriptDiagnostics,
    addUserScriptLogs,
    setUserScriptRosLib,
  });

  const [initialized, setInitialized] = useState(false);
  useLayoutEffect(() => {
    if (initialized) {
      return;
    }
    const {
      globalVariables,
      userScripts,
      layout,
      savedProps,
      userScriptDiagnostics,
      userScriptRosLib,
      userScriptLogs,
    } = props.fixture ?? {};
    if (globalVariables) {
      actions.overwriteGlobalVariables(globalVariables);
    }
    if (userScripts) {
      actions.setUserScripts(userScripts);
    }
    if (layout != undefined) {
      actions.changePanelLayout({ layout });
    }
    if (userScriptDiagnostics) {
      for (const [scriptId, diagnostics] of Object.entries(userScriptDiagnostics)) {
        userScriptActions.setUserScriptDiagnostics(scriptId, diagnostics);
      }
    }
    if (userScriptLogs) {
      for (const [scriptId, logs] of Object.entries(userScriptLogs)) {
        userScriptActions.addUserScriptLogs(scriptId, logs);
      }
    }
    if (userScriptRosLib != undefined) {
      userScriptActions.setUserScriptRosLib(userScriptRosLib);
    }
    if (savedProps) {
      actions.savePanelConfigs({
        configs: Object.entries(savedProps).map(([id, config]) => ({ id, config })),
      });
    }
    setInitialized(true);
  }, [initialized, props.fixture, actions, userScriptActions]);

  const {
    frame = {},
    topics = [],
    datatypes,
    capabilities,
    presence,
    profile,
    activeData,
    progress,
    publish,
    setPublishers,
    setSubscriptions,
    setParameter,
    fetchAsset,
    callService,
  } = props.fixture ?? {};
  let dTypes = datatypes;
  if (!dTypes) {
    const dummyDatatypes: RosDatatypes = new Map();
    for (const { schemaName } of topics) {
      if (schemaName != undefined) {
        dummyDatatypes.set(schemaName, { definitions: [] });
      }
    }
    dTypes = dummyDatatypes;
  }
  // Memoized: a new array would make the mock player deliver the same messages again.
  const allData = useMemo(() => Object.values(frame).flat(), [frame]);

  const inner = (
    <div
      style={{ width: "100%", height: "100%", display: "flex", ...props.style }}
      className={props.className}
    >
      <MockMessagePipelineProvider
        capabilities={capabilities}
        presence={presence}
        topics={topics}
        datatypes={dTypes}
        messages={allData}
        pauseFrame={props.pauseFrame}
        profile={profile}
        activeData={activeData}
        progress={progress}
        publish={publish}
        startPlayback={noop}
        pausePlayback={noop}
        seekPlayback={noop}
        setPublishers={setPublishers}
        setSubscriptions={setSubscriptions}
        setParameter={setParameter}
        fetchAsset={fetchAsset ?? defaultFetchAsset}
        callService={callService}
      >
        <PanelCatalogContext.Provider value={mockPanelCatalog}>
          <AppConfigurationContext.Provider value={mockAppConfiguration}>
            <PanelWrapper
              includeSettings={props.includeSettings}
              settingsWidth={props.settingsWidth}
            >
              {props.children}
            </PanelWrapper>
          </AppConfigurationContext.Provider>
        </PanelCatalogContext.Provider>
      </MockMessagePipelineProvider>
    </div>
  );

  // Wait to render children until we've initialized state as requested in the fixture
  if (!initialized) {
    return null;
  }

  return inner;
}

type Props = UnconnectedProps & {
  includeSettings?: boolean;
  settingsWidth?: number;
  onLayoutAction?: (action: PanelsActions) => void;
};

export default function PanelSetup(props: Props): React.JSX.Element {
  const theme = useTheme();
  return (
    <WorkspaceContextProvider disablePersistenceForStorybook>
      <UserScriptStateProvider>
        <TimelineInteractionStateProvider>
          <MockCurrentLayoutProvider onAction={props.onLayoutAction}>
            <PanelStateContextProvider initialState={props.fixture?.panelState}>
              <AlertsContextProvider>
                <ExtensionCatalogProvider
                  loaders={[]}
                  mockMessageConverters={props.fixture?.messageConverters}
                >
                  <ThemeProvider isDark={theme.palette.mode === "dark"}>
                    <UnconnectedPanelSetup {...props} />
                  </ThemeProvider>
                </ExtensionCatalogProvider>
              </AlertsContextProvider>
            </PanelStateContextProvider>
          </MockCurrentLayoutProvider>
        </TimelineInteractionStateProvider>
      </UserScriptStateProvider>
    </WorkspaceContextProvider>
  );
}
