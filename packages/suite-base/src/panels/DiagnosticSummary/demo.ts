// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { world } from "@digitalis/suite-base/components/PanelDocs/demoWorld";

import type { DiagnosticSummaryConfig } from "./types";

const config: Partial<DiagnosticSummaryConfig> = {};

const demo: PanelDemo = {
  caption:
    "The demo robot's diagnostics after its drive: a hot motor, a dead rear camera and no GPS fix.",
  data: world(),
  config,
};
export default demo;
