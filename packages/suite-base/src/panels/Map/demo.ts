// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";

import type { Config } from "./config";

const config: Partial<Config> = {};

const demo: PanelDemo = {
  caption:
    "The demo robot's GPS track: one lap of the yard's lane, until it loses the fix at its dock.",
  data: world(),
  config,
};
export default demo;
