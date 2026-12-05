// SPDX-License-Identifier: MPL-2.0

import { MessagePipelineContext } from "@lichtblick/suite-base/components/MessagePipeline";

import { alertUser } from "./agentStatus";
import {
  AgentTool,
  numberArg,
  optionalString,
  parseJsonText,
  requiredNumber,
  stringArg,
} from "./tools";
import {
  addWatch,
  cancelWatch,
  Compare,
  COMPARE_OPS,
  DEFAULT_COOLDOWN_S,
  describeWatch,
  useWatches,
} from "./watch";

function compareArg(input: Record<string, unknown>): Compare | undefined {
  const op = optionalString(input, "op");
  if (op == undefined) {
    return undefined;
  }
  if (!(COMPARE_OPS as readonly string[]).includes(op)) {
    throw new Error(`op must be one of ${COMPARE_OPS.join(" ")}`);
  }
  return { op: op as Compare["op"], value: compareValue(input.value) };
}

/** The schema asks for text; numbers and true/false in it compare as such. */
function compareValue(value: unknown): Compare["value"] {
  const parsed = parseJsonText(value);
  if (typeof parsed === "number" || typeof parsed === "boolean" || typeof parsed === "string") {
    return parsed;
  }
  if (typeof value !== "string") {
    throw new Error("value must be set when op is set");
  }
  return value;
}

/** Tools to watch incoming data and wake the agent when a condition comes true, and to alert. */
export function createWatchTools(
  getPipeline: () => MessagePipelineContext,
  /** Whether the user turned on browser notifications for the agent */
  getNotify: () => boolean,
): AgentTool[] {
  const add: AgentTool = {
    name: "add_watch",
    changes: true,
    description: [
      "Wake yourself when incoming data matches, to act then with any tool.",
      'Fires on any value `path` yields: a topic (any message), or a filter ("/topic{field>2}"); `op` + `value` compare the values.',
      `repeat false fires once; true at most once per cooldown_s (default ${DEFAULT_COOLDOWN_S}), with matches in between summarized.`,
      "For past data in a recording use get_messages instead.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            'Message path to watch, e.g. "/battery.percentage" or "/diagnostics.status[:]{level==2}"',
        },
        op: {
          type: "string",
          enum: [...COMPARE_OPS],
          description: "How to compare each value with value; omit to fire on any value",
        },
        // One plain type: Gemini and some local servers reject a list of types.
        value: {
          type: "string",
          description: 'What op compares with: a number ("2.5"), true/false, or text',
        },
        repeat: {
          type: "boolean",
          description:
            "false: fire once, then stop. true: keep firing, at most once per cooldown_s",
        },
        cooldown_s: {
          type: "integer",
          minimum: 1,
          maximum: 86_400,
          description: `With repeat: seconds between wakes, default ${DEFAULT_COOLDOWN_S}`,
        },
        instruction: {
          type: "string",
          description:
            "What you'll do when it fires, e.g. 'tell the user the value', 'screenshot the 3D panel'",
        },
      },
      required: ["path", "repeat", "instruction"],
      additionalProperties: false,
    },
    run: async (input) => {
      const path = stringArg(input, "path");
      // Without a source there's no time to start from, and the message replayed on subscribe
      // would fire the watch at once.
      const now = getPipeline().playerState.activeData?.currentTime;
      if (now == undefined) {
        throw new Error("No data source is open");
      }
      const watch = addWatch({
        path,
        compare: compareArg(input),
        repeat: input.repeat === true,
        cooldownS: numberArg(input, "cooldown_s") ?? DEFAULT_COOLDOWN_S,
        instruction: stringArg(input, "instruction"),
        after: now,
      });
      const known = getPipeline().sortedTopics.some(
        (topic) => topic.name === watch.parsed.topicName,
      );
      return [
        `Watch #${watch.id} set: ${describeWatch(watch)}, ${watch.repeat ? `repeating, cooldown ${watch.cooldownS} s` : "once"}.`,
        known ? "" : `Note: ${watch.parsed.topicName} isn't a topic now; it fires if one appears.`,
        "The user sees it above the input and can cancel it. Tell them briefly what you'll watch for.",
      ]
        .filter(Boolean)
        .join(" ");
    },
  };

  const list: AgentTool = {
    name: "list_watches",
    description: "The watches set up with add_watch, with their matches and wakes so far.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async () => {
      const { watches } = useWatches.getState();
      if (watches.length === 0) {
        return "No watches.";
      }
      return watches
        .map(
          (watch) =>
            `#${watch.id} ${describeWatch(watch)} | ${watch.repeat ? `repeat, cooldown ${watch.cooldownS} s` : "once"} | woke ${watch.fired}x | ${watch.pending?.count ?? 0} matches not told yet | instruction: ${watch.instruction}`,
        )
        .join("\n");
    },
  };

  const cancel: AgentTool = {
    name: "cancel_watch",
    changes: true,
    description: "Stop a watch.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer", minimum: 1, description: "The watch's number from list_watches" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    run: async (input) => {
      const id = requiredNumber(input, "id");
      return cancelWatch(id) ? `Watch #${id} cancelled.` : `No watch #${id}.`;
    },
  };

  const alert: AgentTool = {
    name: "alert_user",
    changes: true,
    description:
      "Get the user's attention now, e.g. when a watch found a problem. Not for routine answers.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "A few words, shown as the alert's heading" },
        message: { type: "string", description: "One or two sentences: what happened and when" },
      },
      required: ["title", "message"],
      additionalProperties: false,
    },
    run: async (input) => {
      alertUser({
        title: stringArg(input, "title"),
        body: stringArg(input, "message"),
        notify: getNotify(),
      });
      return "The user was alerted.";
    },
  };

  return [add, list, cancel, alert];
}
