// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";

import type { RendererConfig } from "./IRenderer";
import { DEMO_POINTS_TOPIC } from "./docs";
import type { LayerSettingsPointExtension } from "./settingsNodes/topics";

const pointSettings: Partial<LayerSettingsPointExtension> = {
  visible: true,
  pointSize: 2,
  colorMode: "colormap",
  colorMap: "turbo",
  colorField: "intensity",
  // Fixed range: the floor (12) stays blue instead of the color map's darkest end.
  minValue: 0,
  maxValue: 100,
};

const config: Partial<RendererConfig> = {
  followTf: "base_link",
  cameraState: {
    distance: 24,
    perspective: true,
    phi: 55,
    target: [0, 0, 0],
    targetOffset: [0, 0, 0],
    targetOrientation: [0, 0, 0, 1],
    thetaOffset: 30,
    fovy: 45,
    near: 0.5,
    far: 5000,
  },
  scene: { enableStats: false },
  topics: { [DEMO_POINTS_TOPIC]: pointSettings },
};

const demo: PanelDemo = {
  caption:
    "The demo robot's last lidar sweep on its dock: the yard's walls, the painted lane and five crates.",
  data: world(),
  config,
};
export default demo;
