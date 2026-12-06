// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";

import { DEMO_PATH, DEMO_RULES } from "./docs";
import type { IndicatorConfig } from "./types";

const config: Partial<IndicatorConfig> = {
  path: DEMO_PATH,
  style: "bulb",
  rules: [DEMO_RULES[0]!],
  fallbackColor: "#27ae60",
  fallbackLabel: "OK",
};

const demo: PanelDemo = {
  caption: "The demo robot's battery, charging back up after it docked.",
  data: world(),
  config,
};
export default demo;
