// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";

import type { VariableSliderConfig } from "./types";

const config: VariableSliderConfig = {
  sliderProps: { min: 0, max: 359, step: 1 },
  globalVariableName: "index",
};

const demo: PanelDemo = {
  caption:
    "A slider for the variable `index`, e.g. to step through the demo robot's 360 lidar beams.",
  data: world(),
  globalVariables: { index: 90 },
  config,
};
export default demo;
