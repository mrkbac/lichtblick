// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";

const demo: PanelDemo = {
  caption:
    "The demo robot's microphone: the three beeps of its docking alarm at 30 s. Seek before 30 s and press play to play it.",
  data: world(),
  config: {},
};
export default demo;
