// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";

import { DEMO_PATH } from "./docs";
import type { TableConfig } from "./index";

const config: TableConfig = { topicPath: DEMO_PATH };

const demo: PanelDemo = {
  caption: "The demo robot's latest diagnostics: twelve checks, some with warnings or errors.",
  data: world(),
  config,
};
export default demo;
