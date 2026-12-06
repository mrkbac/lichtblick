// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";

import { DEMO_PATH } from "./docs";
import type { PieChartConfig } from "./types";

const config: Partial<PieChartConfig> = { path: DEMO_PATH, title: "Power use" };

const demo: PanelDemo = {
  caption:
    "The demo robot's power use in watts on its dock: drive motors, computer, sensors and lights.",
  data: world(),
  config,
};
export default demo;
