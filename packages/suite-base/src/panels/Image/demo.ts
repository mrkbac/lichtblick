// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";
import type { RendererConfig } from "@digitalis/suite-base/panels/ThreeDeeRender/IRenderer";

import { DEMO_IMAGE_TOPIC } from "./docs";

const config: Partial<RendererConfig> = {
  imageMode: { imageTopic: DEMO_IMAGE_TOPIC },
};

const demo: PanelDemo = {
  caption: "The demo robot's front camera on its dock, with the crates its detector found.",
  data: world(),
  config,
};
export default demo;
