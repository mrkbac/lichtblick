// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";

import type { TransformTreeConfig } from "./types";

const config: Partial<TransformTreeConfig> = {};

const demo: PanelDemo = {
  caption:
    "The demo robot's transforms. Press play: the IMU gets a second parent at 0.5 s and the rear camera goes stale at 25 s.",
  // From the start: the panel builds its tree from the transforms it sees play, not a seek's.
  data: world({ at: 0 }),
  config,
};
export default demo;
