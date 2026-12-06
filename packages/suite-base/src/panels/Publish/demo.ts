// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";
import { WORLD } from "@digitalis/suite-base/components/PanelDocs/demoWorld/topics";

import type { PublishConfig } from "./types";

const config: PublishConfig = {
  topicName: WORLD.say,
  datatype: "std_msgs/String",
  advancedView: true,
  value: JSON.stringify({ data: "Docking now" }, undefined, 2),
};

const demo: PanelDemo = {
  caption:
    "Messages go to the demo robot and come back in Raw Messages beside it; nothing leaves this page.",
  data: world({ live: true }),
  beside: { "RawMessages!echo": { topicPath: WORLD.say } },
  config,
};
export default demo;
