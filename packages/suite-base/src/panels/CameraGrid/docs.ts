// SPDX-License-Identifier: MPL-2.0

import type { PanelDocs } from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import { WORLD } from "@digitalis/suite-base/components/PanelDocs/demoWorld/topics";
import { sharedI18nObject } from "@digitalis/suite-base/i18n";
import { ALL_SUPPORTED_ANNOTATION_SCHEMAS } from "@digitalis/suite-base/panels/ThreeDeeRender/renderables/ImageMode/annotations/normalizeAnnotations";

import { IMAGE_SCHEMAS } from "./layout";
import { buildSettingsTree } from "./settings";
import { DEFAULT_CONFIG, makeTile, type CameraGridConfig } from "./types";

// The demo's cameras (demo.ts), kept here so the docs chunk doesn't pull in the demo.
export const DEMO_CAMERAS: readonly string[] = WORLD.cameras;
export const DEMO_UPSIDE_DOWN = WORLD.rearCamera;

const docs: PanelDocs = {
  intro: "Shows many camera topics side by side in one grid, with optional annotations.",
  schemas: [...IMAGE_SCHEMAS, ...ALL_SUPPORTED_ANNOTATION_SCHEMAS],
  openInSchemas: IMAGE_SCHEMAS,
  // One example camera with an annotation topic, so the per-camera fields are listed too.
  settings: (config) =>
    buildSettingsTree(
      {
        ...DEFAULT_CONFIG,
        tiles: [makeTile("Camera")],
        ...config,
      },
      [],
      ["Annotation topic"],
      sharedI18nObject.getFixedT(null, "cameraGrid"),
    ),
  demo: async () => await import("./demo"),
  tasks: [
    {
      title: "Show every camera at once",
      intro: "Fill the grid with all compressed camera topics.",
      steps: ["Open **Settings › Cameras**.", "Click **Show all**."],
    },
    {
      title: "Turn a camera that is mounted upside down",
      steps: [
        `In **Settings › Cameras**, open the camera, e.g. **${DEMO_UPSIDE_DOWN}**.`,
        "Set **Rotation** to `180°`.",
      ],
      demo: {
        tiles: DEMO_CAMERAS.map((topic) => ({
          ...makeTile(topic),
          rotation: topic === DEMO_UPSIDE_DOWN ? 180 : 0,
          annotationTopics: topic === WORLD.frontCamera ? [WORLD.detections] : [],
        })),
      } satisfies Partial<CameraGridConfig>,
    },
    {
      title: "Draw detections on a camera",
      intro: "Annotation topics next to the camera's topic show by default.",
      steps: [
        "Open the camera in **Settings › Cameras**.",
        "Turn on other topics under **Annotations**.",
      ],
    },
    {
      title: "Compare the same spot in every camera",
      steps: ["Turn on **Link zoom**.", "Zoom into one camera; the others follow."],
      demo: { linkZoom: true } satisfies Partial<CameraGridConfig>,
    },
  ],
};
export default docs;
