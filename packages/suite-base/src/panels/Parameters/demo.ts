// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";

const demo: PanelDemo = {
  caption: "The demo robot's parameters; edits stay on this page.",
  data: world({ live: true }),
  config: {},
};
export default demo;
