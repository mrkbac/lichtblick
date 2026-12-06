// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";
import { WORLD } from "@digitalis/suite-base/components/PanelDocs/demoWorld/topics";

import type { TeleopConfig } from "./types";

const config: Partial<TeleopConfig> = { topic: WORLD.cmdVel };

const demo: PanelDemo = {
  caption:
    "Commands go to the demo robot and come back in Raw Messages beside it; nothing leaves this page.",
  data: world({ live: true }),
  beside: { "RawMessages!echo": { topicPath: WORLD.cmdVel } },
  config,
};
export default demo;
