// SPDX-License-Identifier: MPL-2.0

import type { PanelDemo } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";

import type { NotesConfig } from "./types";

const config: NotesConfig = {
  text: [
    "# Test run 12",
    "",
    "Drive **one lap** of the yard's lane, then dock.",
    "",
    "- [x] Check battery",
    "- [x] Clear the lane",
    "- [ ] Find out why the rear camera drops",
    "- [ ] Dock and stop the recording",
  ].join("\n"),
};

const demo: PanelDemo = {
  caption: "A note for the demo robot's test run: a checklist.",
  data: {},
  config,
};
export default demo;
