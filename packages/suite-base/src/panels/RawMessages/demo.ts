// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";
import type { RawMessagesVirtualPanelConfig } from "@digitalis/suite-base/panels/RawMessagesCommon/types";

import { DEMO_ODOM } from "./docs";

const config: Partial<RawMessagesVirtualPanelConfig> = { topicPath: DEMO_ODOM };

const demo: PanelDemo = {
  caption: "The demo robot's latest odometry message, parked on its dock.",
  data: world(),
  config,
};
export default demo;
