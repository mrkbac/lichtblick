// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";

import type { Config } from "./types";

// rosgraph_msgs/Log DEBUG: show everything.
const config: Partial<Config> = { searchTerms: [], minLogLevel: 1 };

const demo: PanelDemo = {
  caption:
    "The demo robot's 40 s of logs: lidar timeouts, a lost rear camera, a low battery and docking.",
  // Before its first warning, so Next warning finds one.
  data: world({ at: 5 }),
  config,
};
export default demo;
