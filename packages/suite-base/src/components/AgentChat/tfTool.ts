// SPDX-License-Identifier: MPL-2.0

import type { MessagePipelineContext } from "@lichtblick/suite-base/components/MessagePipeline";
import type { CurrentLayoutActions } from "@lichtblick/suite-base/context/CurrentLayoutContext";

import { AgentTool } from "./tools";

/** The transform tree tools. Their code loads on first use (see tfTree.ts). */
export function createTfTools(
  getPipeline: () => MessagePipelineContext,
  actions: CurrentLayoutActions,
): AgentTool[] {
  const getTfTree: AgentTool = {
    name: "get_tf_tree",
    description:
      "The transform (tf) tree at the playhead, as the Transform Tree panel shows it: each frame under its parent with its transform, static or rate and age, problems first (several roots, cycles, stale frames, frames with several parents, frames 3D panels draw that no transform connects), and the user's offsets. Use it when data shows up in the wrong place or a frame is missing; fix with set_frame_offset.",
    inputSchema: {
      type: "object",
      properties: {
        frame: {
          type: "string",
          description: "Show only this frame, its ancestors and subtree",
        },
        topics: {
          type: "array",
          items: { type: "string" },
          description:
            "Transform topics to read; default those the Transform Tree panel shows, else all",
        },
      },
      additionalProperties: false,
    },
    run: async (input, signal) => {
      const { readTfTree } = await import("./tfTree");
      return await readTfTree(getPipeline, actions, input, signal);
    },
  };

  const setFrameOffsetTool: AgentTool = {
    name: "set_frame_offset",
    description:
      "Attach a frame that no transform connects, or correct a frame's transform, for every 3D and Image panel; the user's other offsets stay. With parent (only for frames the recording gives no parent), xyz and rpy are the whole parent-to-frame transform. Without, they add to the recorded transform: xyz in m along the parent's axes, rpy in degrees around the frame's own x, then y, then z. Omitted values keep their current offset. clear removes the frame's offset and attachment.",
    inputSchema: {
      type: "object",
      properties: {
        frame: { type: "string", description: "The frame to attach or correct, from get_tf_tree" },
        parent: {
          type: "string",
          description: "Frame to attach it under, only when the recording gives it no parent",
        },
        xyz: {
          type: "array",
          items: { type: "number" },
          minItems: 3,
          maxItems: 3,
          description: "Translation [x, y, z] in meters",
        },
        rpy: {
          type: "array",
          items: { type: "number" },
          minItems: 3,
          maxItems: 3,
          description: "Rotation [roll, pitch, yaw] in degrees",
        },
        clear: { type: "boolean", description: "true removes the frame's offset and attachment" },
      },
      required: ["frame"],
      additionalProperties: false,
    },
    confirm: (input) => ({
      summary:
        input.clear === true
          ? `Reset frame ${String(input.frame)}`
          : `Adjust frame ${String(input.frame)}`,
      detail: JSON.stringify(input, undefined, 2),
    }),
    run: async (input) => {
      const { setFrameOffset } = await import("./tfTree");
      return setFrameOffset(actions, input);
    },
  };

  return [getTfTree, setFrameOffsetTool];
}
