// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";

import { DEMO_SPEED } from "./docs";
import type { PlotConfig } from "./utils/config";

const config: Partial<PlotConfig> = {
  paths: [{ value: DEMO_SPEED, enabled: true, timestampMethod: "receiveTime" }],
  xAxisVal: "timestamp",
  showLegend: true,
  legendDisplay: "floating",
};

const demo: PanelDemo = {
  caption: "The demo robot's speed while it drives a lap of the yard and docks.",
  data: world(),
  config,
};
export default demo;
