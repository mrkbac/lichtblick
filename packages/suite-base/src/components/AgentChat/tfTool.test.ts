// SPDX-License-Identifier: MPL-2.0

import { MessagePipelineContext } from "@lichtblick/suite-base/components/MessagePipeline";
import { CurrentLayoutActions } from "@lichtblick/suite-base/context/CurrentLayoutContext";
import { LayoutData } from "@lichtblick/suite-base/context/CurrentLayoutContext/actions";
import { EMPTY_OFFSETS } from "@lichtblick/suite-base/panels/ThreeDeeRender/transforms/transformOffsets";
import { useUnattachedFramesStore } from "@lichtblick/suite-base/panels/ThreeDeeRender/transforms/unattachedFrames";
import {
  addTransformState,
  EMPTY_TRANSFORM_STATE,
} from "@lichtblick/suite-base/panels/TransformTree/tree";
import { PLAYER_CAPABILITIES } from "@lichtblick/suite-base/players/constants";
import { MessageEvent } from "@lichtblick/suite-base/players/types";

import { createTfTools } from "./tfTool";
import { describeTfTree, TfSnapshot } from "./tfTree";

const SCHEMA = "tf2_msgs/msg/TFMessage";

function tf(topic: string, receiveSec: number, pairs: [string, string][]): MessageEvent {
  return {
    topic,
    schemaName: SCHEMA,
    receiveTime: { sec: receiveSec, nsec: 0 },
    sizeInBytes: 0,
    message: {
      transforms: pairs.map(([parent, child]) => ({
        header: { stamp: { sec: receiveSec, nsec: 0 }, frame_id: parent },
        child_frame_id: child,
        transform: {
          translation: { x: 1, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
      })),
    },
  };
}

const TOPICS = [
  { name: "/tf", isStatic: false },
  { name: "/tf_static", isStatic: true },
];

function snapshot(events: MessageEvent[], extra: Partial<TfSnapshot> = {}): TfSnapshot {
  const state = addTransformState(EMPTY_TRANSFORM_STATE, events);
  return {
    entries: state.entries,
    topics: TOPICS,
    malformedTopics: state.malformedTopics,
    offsets: EMPTY_OFFSETS,
    unattached: [],
    now: 10,
    start: 0,
    ...extra,
  };
}

describe("describeTfTree", () => {
  it("lists frames under their parent with static or rate", () => {
    const events = [
      tf("/tf_static", 0, [["base", "lidar"]]),
      ...[9, 9.5, 10].map((t) => tf("/tf", t, [["map", "base"]])),
    ];
    const text = describeTfTree(snapshot(events));
    expect(text).toContain("No problems found.");
    expect(text).toMatch(/^map$/m);
    expect(text).toMatch(/^ {2}base \| xyz=\[1, 0, 0\] rpy=\[0, 0, 0\] \| 2 Hz, 0 s ago, \/tf$/m);
    expect(text).toMatch(/^ {4}lidar \| .* \| static, \/tf_static$/m);
  });

  it("reports stale frames, several roots, cycles and unattached frames", () => {
    const events = [
      tf("/tf", 1, [["map", "base"]]),
      tf("/tf", 1.1, [["map", "base"]]),
      tf("/tf_static", 0, [["odom", "x"]]),
      tf("/tf_static", 0, [
        ["a", "b"],
        ["b", "a"],
        ["x1", "c"],
        ["c", "x2"],
        ["x2", "x1"],
        ["x1", "0tail"],
      ]),
    ];
    const text = describeTfTree(snapshot(events, { unattached: ["camera", "base"] }));
    expect(text).toContain("base: stale, last update 8.9 s ago, usually 10 Hz");
    expect(text).toContain("2 separate trees, roots: map, odom");
    expect(text).toContain("cycle: a -> b -> a");
    // 0tail hangs off the loop and is visited first: it isn't part of the cycle.
    expect(text).toContain("cycle: x1 -> x2 -> c -> x1");
    expect(text.match(/cycle:/g)).toHaveLength(2);
    expect(text).not.toContain("0tail ->");
    expect(text).toContain("Dynamic topics read over the last 10 s");
    // base is in the tree, so only camera is unconnected.
    expect(text).toContain("link them to nothing): camera\n");
  });

  it("keeps big trees small and focuses on one frame", () => {
    const pairs: [string, string][] = Array.from({ length: 300 }, (_, i) => ["root", `f${i}`]);
    pairs.push(["f5", "deep"]);
    const snap = snapshot([tf("/tf_static", 0, pairs)]);
    const text = describeTfTree(snap, { maxFrames: 20 });
    expect(text).toContain("…282 more frames");
    expect(text.split("\n").filter((line) => line.startsWith("  f"))).toHaveLength(19);

    const focused = describeTfTree(snap, { focus: "f5" });
    expect(focused).toMatch(/^root\n {2}f5 .*\n {4}deep /m);
    expect(focused).not.toContain("f6 ");
    // Many separate trees: the problem list is capped, the focused frame still shows.
    const roots: [string, string][] = Array.from({ length: 100 }, (_, i) => [`r${i}`, `c${i}`]);
    const many = describeTfTree(snapshot([tf("/tf_static", 0, roots)]), { focus: "c7" });
    expect(many).toContain("roots: r0, r1,");
    expect(many).toContain(" and 80 more");
    expect(many).toMatch(/^r7\n {2}c7 /m);
    // A deep chain: the focused frame comes right after its nearest ancestors.
    const chain = Array.from({ length: 300 }, (_, i): [string, string] => [`d${i}`, `d${i + 1}`]);
    const deep = describeTfTree(snapshot([tf("/tf_static", 0, chain)]), { focus: "d250" });
    expect(deep).toContain("…230 more ancestors above d230");
    expect(deep).toMatch(/^ {40}d250 \| /m);

    // One huge diagnostic (a frame published under thousands of long-named parents) is clipped.
    const parents = Array.from({ length: 3000 }, (_, i): [string, string] => [
      `parent_${i}_${"x".repeat(20)}`,
      "child",
    ]);
    const huge = describeTfTree(
      snapshot(parents.map(([parent]) => tf("/tf_static", 0, [[parent, "child"]]))),
      { focus: "child" },
    );
    expect(huge).toMatch(/^ {2}child \| /m);

    expect(describeTfTree({ ...snap, unattached: ["cam"] }, { focus: "cam" })).toContain(
      "cam is not in the tree: 3D panels draw it",
    );
  });

  it("shows frames attached in the offsets", () => {
    const text = describeTfTree(
      snapshot([tf("/tf_static", 0, [["base", "lidar"]])], {
        offsets: {
          frames: { cam: { xyz: [0, 0, 1], rpy: [0, 0, 90], parent: "base" } },
        },
        unattached: ["cam"],
      }),
    );
    expect(text).toContain("No problems found.");
    expect(text).toMatch(
      /^ {2}cam \| .* \| attached by the user \| offset xyz=\[0, 0, 1\] rpy=\[0, 0, 90\]$/m,
    );
  });
});

describe("tf tools", () => {
  function setup() {
    const layout: LayoutData = {
      configById: {
        "TransformTree!a": { topics: { "/tf_static": { visible: false } } },
      },
      layout: { panels: ["TransformTree!a"] },
      globalVariables: {
        transformOffsets: {
          frames: { lidar: { xyz: [0.1, 0, 0], rpy: [0, 0, 0] } },
        },
      },
      playbackConfig: { speed: 1 },
    };
    const actions = {
      getCurrentLayoutState: () => ({
        selectedLayout: { id: "l", data: layout },
      }),
      setGlobalVariables: vi.fn((vars: Record<string, unknown>) => {
        layout.globalVariables = {
          ...layout.globalVariables,
          ...vars,
        } as LayoutData["globalVariables"];
      }),
    } as unknown as CurrentLayoutActions;
    const messages: Record<string, MessageEvent[]> = {
      "/tf": [tf("/tf", 9, [["map", "base"]])],
      "/tf_static": [tf("/tf_static", 0, [["base", "lidar"]])],
    };
    const getBatchIterator = vi.fn((topic: string) =>
      (async function* () {
        for (const msgEvent of messages[topic] ?? []) {
          yield { type: "message-event" as const, msgEvent };
        }
      })(),
    );
    const pipeline = {
      playerState: {
        capabilities: [PLAYER_CAPABILITIES.playbackControl],
        activeData: {
          startTime: { sec: 0, nsec: 0 },
          endTime: { sec: 20, nsec: 0 },
          currentTime: { sec: 10, nsec: 0 },
        },
      },
      sortedTopics: [
        { name: "/tf", schemaName: SCHEMA },
        { name: "/tf_static", schemaName: SCHEMA },
        { name: "/points", schemaName: "sensor_msgs/msg/PointCloud2" },
      ],
      getBatchIterator,
    } as unknown as MessagePipelineContext;
    const [getTfTree, setFrameOffset] = createTfTools(() => pipeline, actions);
    // These tools answer with text only.
    const run = async (tool: typeof getTfTree, input: Record<string, unknown>) =>
      (await tool!.run(input, new AbortController().signal)) as string;
    return {
      actions,
      getBatchIterator,
      getTfTree: getTfTree!,
      setFrameOffset: setFrameOffset!,
      run,
    };
  }

  it("reads the topics the Transform Tree panel shows, or the ones asked for", async () => {
    const { getBatchIterator, getTfTree, run } = setup();
    const text = await run(getTfTree, {});
    expect(getBatchIterator.mock.calls.map(([topic]) => topic)).toEqual(["/tf"]);
    expect(text).toContain("Transform topics: /tf (dynamic)\n");
    expect(await run(getTfTree, { topics: ["/tf", "/tf_static"] })).toContain(
      "    lidar | xyz=[1, 0, 0] rpy=[0, 0, 0] | static, /tf_static | offset xyz=[0.1, 0, 0]",
    );
    await expect(run(getTfTree, { topics: ["/points"] })).rejects.toThrow("Not transform topics");
    const stopped = new AbortController();
    stopped.abort();
    await expect(getTfTree.run({}, stopped.signal)).rejects.toThrow();
    // A stop while an iterator waits, which then ends with no further message: no later topic is read.
    const stopping = new AbortController();
    getBatchIterator.mockImplementationOnce(() =>
      (async function* () {
        stopping.abort();
        yield* [];
      })(),
    );
    getBatchIterator.mockClear();
    await expect(
      getTfTree.run({ topics: ["/tf_static", "/tf"] }, stopping.signal),
    ).rejects.toThrow();
    expect(getBatchIterator).toHaveBeenCalledTimes(1);
  });

  it("attaches a frame without dropping the user's other offsets", async () => {
    const { actions, getTfTree, setFrameOffset, run } = setup();
    useUnattachedFramesStore.getState().report("3D!a", ["cam"]);
    expect(await run(getTfTree, {})).toContain("link them to nothing): cam");

    await run(setFrameOffset, { frame: "cam", parent: "base", xyz: [0, 0, 1] });
    expect(actions.setGlobalVariables).toHaveBeenCalledWith({
      transformOffsets: {
        frames: {
          lidar: { xyz: [0.1, 0, 0], rpy: [0, 0, 0] },
          cam: { xyz: [0, 0, 1], rpy: [0, 0, 0], parent: "base" },
        },
      },
    });
    const text = await run(getTfTree, {});
    expect(text).toContain("No problems found.");
    expect(text).toMatch(/^ {4}cam \| .* \| attached by the user \| offset xyz=\[0, 0, 1\]/m);

    // Only rpy changes; xyz and the parent stay.
    await run(setFrameOffset, { frame: "cam", rpy: [0, 0, 90] });
    expect(await run(getTfTree, {})).toContain("offset xyz=[0, 0, 1] rpy=[0, 0, 90]");
    await run(setFrameOffset, { frame: "cam", clear: true });
    expect(await run(getTfTree, {})).toContain("link them to nothing): cam");
    useUnattachedFramesStore.getState().report("3D!a", undefined);
  });
});
