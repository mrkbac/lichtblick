// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";

import type { WatchConfig } from "./config";
import { DEMO_POSITION, DEMO_SPEED } from "./docs";

const config: Partial<WatchConfig> = {
  rows: [
    { id: "speed", path: DEMO_SPEED },
    { id: "x", path: `${DEMO_POSITION}.x` },
  ],
};

const demo: PanelDemo = {
  caption: "The demo robot's speed and position after its lap of the yard.",
  data: world(),
  config,
};
export default demo;
