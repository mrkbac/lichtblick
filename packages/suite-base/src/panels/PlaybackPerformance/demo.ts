// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";
import { WORLD } from "@digitalis/suite-base/components/PanelDocs/demoWorld/topics";

const demo: PanelDemo = {
  caption: "Live numbers of this page: press play to fill in the playback rows.",
  data: world(),
  // A subscriber, so the per-topic rows have a topic to show.
  beside: { "RawMessages!odom": { topicPath: WORLD.odom } },
  config: {},
};
export default demo;
