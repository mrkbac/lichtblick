// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";

import { DEMO_MODE } from "./docs";
import type { StateTransitionConfig } from "./types";

const config: Partial<StateTransitionConfig> = {
  paths: [{ value: DEMO_MODE, timestampMethod: "receiveTime" }],
};

const demo: PanelDemo = {
  caption: "The demo robot's mode and battery while it waits, drives a lap, docks and charges.",
  data: world(),
  config,
};
export default demo;
