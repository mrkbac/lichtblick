// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";
import { WORLD } from "@digitalis/suite-base/components/PanelDocs/demoWorld/topics";

import type { Config } from "./types";

const config: Config = {
  serviceName: WORLD.lightsService,
  requestPayload: JSON.stringify({ data: true }, undefined, 2),
};

const demo: PanelDemo = {
  caption: "The demo robot's connection, with a lights service that answers after 0.3 s.",
  data: world({ live: true }),
  config,
};
export default demo;
