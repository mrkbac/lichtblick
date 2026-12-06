// SPDX-License-Identifier: MPL-2.0

import { MESSAGE_EDITOR_BUTTONS } from "@digitalis/suite-base/components/MessageEditor/buttons";
import type { PanelDocs } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";

import { CALL_SERVICE_BUTTONS } from "./buttons";
import { buildSettingsTree, defaultConfig } from "./settings";
import type { Config } from "./types";

const docs: PanelDocs = {
  intro: "Calls a service with a request you edit and shows the response.",
  buttons: [...Object.values(MESSAGE_EDITOR_BUTTONS), ...Object.values(CALL_SERVICE_BUTTONS)],
  settings: (config) => buildSettingsTree({ ...defaultConfig, ...config }, []),
  demo: async () => await import("./demo"),
  tasks: [
    {
      title: "Call a service",
      intro:
        "Needs a live connection that supports services, e.g. Rosbridge or Foxglove WebSocket.",
      steps: [
        "Set **Service name** to e.g. `/lights/set_enabled`.",
        "Fill in the request, e.g. `data` = `true`.",
        "Click **Call service /lights/set_enabled**.",
        "Read the reply under **Response**.",
      ],
    },
    {
      title: "Repeat an earlier call",
      intro: "The panel keeps recent calls with their response and latency.",
      steps: [
        "Open the history list next to **Response**.",
        "Select an earlier call to see its response.",
        "Click **Re-run call** to send it again.",
        "Or click **Restore request** to edit it first.",
      ],
    },
    {
      title: "Label the call button",
      intro: "Name the button after what it does.",
      steps: ["Set **Title** to e.g. `Reset odometry`.", "Set **Color** to make it stand out."],
      demo: { buttonText: "Reset odometry", buttonColor: "#2e7d32" } satisfies Partial<Config>,
    },
    {
      title: "Save a request for later",
      intro: "Switch between requests you send often.",
      steps: [
        "Click **Presets**.",
        "Click **Save current as preset…** and name it.",
        "Click **Presets** and select it to load it again.",
      ],
    },
  ],
  sections: [
    {
      title: "Request",
      items: [["Form / JSON", "Edit fields in a form or as raw JSON."]],
    },
  ],
};

export default docs;
