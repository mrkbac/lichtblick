// SPDX-License-Identifier: MPL-2.0

import { MESSAGE_EDITOR_BUTTONS } from "@digitalis/suite-base/components/MessageEditor/buttons";
import type { PanelDocs } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";

import { PUBLISH_BUTTONS } from "./buttons";
import { buildSettingsTree, defaultConfig } from "./settingsTree";
import type { PublishConfig } from "./types";

const docs: PanelDocs = {
  intro: "Publishes a message on a topic, once or repeatedly, on data sources that support it.",
  buttons: [...Object.values(MESSAGE_EDITOR_BUTTONS), ...Object.values(PUBLISH_BUTTONS)],
  settings: (config) => buildSettingsTree({ ...defaultConfig, ...config }, [], []),
  demo: async () => await import("./demo"),
  tasks: [
    {
      title: "Publish a message",
      intro: "Needs a live connection that can publish, e.g. Rosbridge or Foxglove WebSocket.",
      steps: [
        "Set **Topic** to e.g. `/robot/say`.",
        "Set **Message schema** to e.g. `std_msgs/String`.",
        "Fill in the fields, e.g. `data` = `hello`.",
        "Click **Publish**.",
      ],
    },
    {
      title: "Publish repeatedly",
      intro: "Keep sending a command or heartbeat at a fixed rate.",
      steps: [
        "Set **Repeat rate (Hz)** to e.g. `10`.",
        "Click **10 Hz** next to **Publish** to start.",
        "Click **Stop** to end.",
      ],
    },
    {
      title: "Make a one-click button",
      intro: "Turn the panel into a single labeled button, e.g. for a dashboard.",
      steps: [
        "Set up the message as above.",
        "Turn off **Editing mode**.",
        "Set **Title** to e.g. `Start mission`.",
        "Set **Color** to make it stand out.",
      ],
      demo: {
        advancedView: false,
        buttonText: "Start mission",
        buttonColor: "#2e7d32",
      } satisfies Partial<PublishConfig>,
    },
    {
      title: "Save a message for later",
      intro: "Switch between messages you send often.",
      steps: [
        "Click **Presets**.",
        "Click **Save current as preset…** and name it.",
        "Click **Presets** and select it to load it again.",
      ],
    },
  ],
  sections: [
    {
      title: "Editor",
      items: [["Form / JSON", "Edit fields in a form or as raw JSON."]],
    },
  ],
};

export default docs;
