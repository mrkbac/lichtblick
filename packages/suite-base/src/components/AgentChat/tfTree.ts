// SPDX-License-Identifier: MPL-2.0

// What the tf tools do. Loaded only when the agent uses one, since it pulls in Transform Tree
// and 3D panel code that the startup bundle shouldn't carry.

import { compare, fromSec, subtract, Time, toSec } from "@foxglove/rostime";

import { Immutable } from "@lichtblick/suite";
import { MessagePipelineContext } from "@lichtblick/suite-base/components/MessagePipeline";
import { CurrentLayoutActions } from "@lichtblick/suite-base/context/CurrentLayoutContext";
import {
  frameOffset,
  parseTransformOffsets,
  quatToRosRpyDegrees,
  TRANSFORM_OFFSETS_VARIABLE,
  TransformOffsets,
  Vec3,
  withFrameOffset,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/transforms/transformOffsets";
import {
  allUnattachedFrames,
  useUnattachedFramesStore,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/transforms/unattachedFrames";
import { resolveTopics } from "@lichtblick/suite-base/panels/TransformTree/settings";
import { isTransformSchema } from "@lichtblick/suite-base/panels/TransformTree/transforms";
import {
  addTransformState,
  ATTACHED_TOPIC,
  buildRows,
  EMPTY_TRANSFORM_STATE,
  withAttachedFrames,
} from "@lichtblick/suite-base/panels/TransformTree/tree";
import {
  FrameEntries,
  FrameRow,
  TransformTreeConfig,
} from "@lichtblick/suite-base/panels/TransformTree/types";
import { isRecordingSource } from "@lichtblick/suite-base/players/constants";
import { MessageEvent } from "@lichtblick/suite-base/players/types";
import { getPanelTypeFromId } from "@lichtblick/suite-base/util/layout";

import { capText, optionalString, round, stringArg, stringList } from "./tools";

/** Dynamic transforms are read this far back from the playhead, enough for their rate and age. */
const DYNAMIC_WINDOW_S = 10;
const DEFAULT_MAX_FRAMES = 150;
/** Problem lines and frame names per line, so a broken tree can't push the tree itself out */
const MAX_PROBLEMS = 30;
const MAX_NAMES = 20;
const MAX_PROBLEM_CHARS = 300;
/** Ancestors shown above a focused frame, so a deep chain can't push the frame itself out */
const MAX_ANCESTORS = 20;
/** Static messages folded into the tree at a time, so a long recording isn't held in memory */
const STATIC_BATCH = 500;

const vec = (v: readonly number[]) => `[${v.map(round).join(", ")}]`;
const names = (list: readonly string[]) =>
  list.length > MAX_NAMES
    ? `${list.slice(0, MAX_NAMES).join(", ")} and ${list.length - MAX_NAMES} more`
    : list.join(", ");

/** The transforms of one tf tree read, ready to describe. */
export type TfSnapshot = {
  entries: FrameEntries;
  topics: readonly { name: string; isStatic: boolean }[];
  malformedTopics: ReadonlySet<string>;
  offsets: TransformOffsets;
  /** Frames 3D panels draw but no transform connects */
  unattached: readonly string[];
  /** Playback time in seconds */
  now: number;
  /** Recording start in seconds, so times read like the timeline */
  start: number;
};

/**
 * The tf tree as the Transform Tree panel builds it, as text: problems first (roots, cycles,
 * stale frames, frames with several parents, frames nothing connects), then the tree with each
 * frame's transform, rate and the user's offsets. `focus` keeps one frame's ancestors and subtree.
 */
export function describeTfTree(
  snapshot: TfSnapshot,
  { focus, maxFrames = DEFAULT_MAX_FRAMES }: { focus?: string; maxFrames?: number } = {},
): string {
  const { topics, malformedTopics, offsets, now, start } = snapshot;
  const entries = withAttachedFrames(snapshot.entries, offsets, now);
  const staticTopics = new Set([
    ...topics.filter((t) => t.isStatic).map((t) => t.name),
    ATTACHED_TOPIC,
  ]);
  const rows = buildRows({
    current: entries,
    known: entries,
    now,
    collapsed: new Set(),
    staticTopics,
  });
  const parents = new Set([...entries.values()].map((entry) => entry.parent));
  const inTree = (frame: string) => entries.has(frame) || parents.has(frame);

  const problems: string[] = [];
  const roots = rows.filter((row) => row.entry == undefined).map((row) => row.frame);
  if (roots.length > 1) {
    problems.push(`${roots.length} separate trees, roots: ${names(roots)}`);
  }
  // buildRows starts a cycle's frames at depth 0, though they have a parent.
  const inCycle = new Set<string>();
  for (const row of rows) {
    if (row.depth === 0 && row.entry != undefined) {
      // The walk may enter the cycle from a frame outside it: report only the loop.
      const path = [row.frame];
      let p = row.entry.parent;
      while (!path.includes(p)) {
        path.push(p);
        p = entries.get(p)?.parent ?? row.frame;
      }
      const cycle = path.slice(path.indexOf(p));
      // Every frame of the loop, and any tail into it, enters the same loop: report it once.
      if (inCycle.has(p)) {
        continue;
      }
      cycle.forEach((frame) => inCycle.add(frame));
      problems.push(`cycle: ${[...cycle, p].join(" -> ")}`);
    }
  }
  for (const row of rows) {
    for (const warning of row.warnings) {
      if (warning === "stale") {
        const rate = row.rate != undefined ? `, usually ${round(row.rate)} Hz` : "";
        problems.push(`${row.frame}: stale, last update ${round(row.age ?? 0)} s ago${rate}`);
      } else if (warning === "multipleParents") {
        problems.push(
          `${row.frame}: published with several parents: ${names(row.entry?.parents ?? [])}`,
        );
      }
    }
  }
  const unattached = snapshot.unattached.filter((frame) => !inTree(frame));
  if (unattached.length > 0) {
    problems.push(
      `not connected (3D panels draw data in these frames, but their transforms link them to nothing): ${names(unattached)}`,
    );
  }
  for (const topic of malformedTopics) {
    problems.push(`${topic}: some transforms were malformed and skipped`);
  }

  const dynamic = topics.some((t) => !t.isStatic);
  let shown = rows;
  const header: string[] = [];
  if (focus != undefined) {
    const at = rows.findIndex((row) => row.frame === focus);
    if (at === -1) {
      header.push(
        unattached.includes(focus)
          ? `${focus} is not in the tree: 3D panels draw it, but their transforms link it to nothing. Attach it with set_frame_offset.`
          : `${focus} is not in the tree and no 3D panel reported it${dynamic ? `, or it had no transform in the last ${DYNAMIC_WINDOW_S} s` : ""}.`,
      );
      shown = [];
    } else {
      const ancestors = new Set<string>();
      for (let p = entries.get(focus)?.parent; p != undefined && !ancestors.has(p); ) {
        ancestors.add(p);
        p = entries.get(p)?.parent;
      }
      const end = rows.findIndex((row, i) => i > at && row.depth <= rows[at]!.depth);
      const above = rows.slice(0, at).filter((row) => ancestors.has(row.frame));
      if (above.length > MAX_ANCESTORS) {
        header.push(
          `…${above.length - MAX_ANCESTORS} more ancestors above ${above.at(-MAX_ANCESTORS)!.frame}`,
        );
      }
      shown = [...above.slice(-MAX_ANCESTORS), ...rows.slice(at, end === -1 ? undefined : end)];
    }
  }
  const hidden = Math.max(0, shown.length - maxFrames);

  return capText(
    [
      `Transform topics: ${topics.map((t) => `${t.name} (${t.isStatic ? "static" : "dynamic"})`).join(", ") || "none"}`,
      `Frames: ${entries.size}, at [${round(now - start)} s](#t=${round(now - start)}).`,
      dynamic
        ? `Dynamic topics read over the last ${DYNAMIC_WINDOW_S} s: frames not published in that time are missing.`
        : "",
      problems.length === 0 ? "No problems found." : `Problems (${problems.length}):`,
      // Clipped, so long frame names or cycles can't push the tree out of the result.
      ...problems
        .slice(0, MAX_PROBLEMS)
        .map((line) =>
          line.length > MAX_PROBLEM_CHARS ? `${line.slice(0, MAX_PROBLEM_CHARS)}…` : line,
        ),
      problems.length > MAX_PROBLEMS ? `…${problems.length - MAX_PROBLEMS} more problems` : "",
      "",
      ...header,
      shown.length > 0
        ? "Tree (xyz in m in the parent, rpy in degrees around the parent's fixed x, y, z):"
        : "",
      // Indented from the first shown row, so a focus deep in a chain doesn't waste the output on spaces.
      ...shown.slice(0, maxFrames).map((row) => rowLine(row, offsets, shown[0]!.depth)),
      hidden > 0 ? `…${hidden} more frames: pass frame to see one subtree` : "",
      `Offsets (transformOffsets variable): ${JSON.stringify(offsets.frames)}${offsets.showOriginal === true ? ", ignored: showOriginal is on" : ""}`,
    ]
      .filter((line, i, all) => line !== "" || all[i - 1] !== "")
      .join("\n"),
    "pass frame to see one subtree",
  );
}

function rowLine(row: FrameRow, offsets: TransformOffsets, baseDepth: number): string {
  const { entry } = row;
  const parts = [`${"  ".repeat(row.depth - baseDepth)}${row.frame}`];
  if (entry) {
    const rpy = quatToRosRpyDegrees([
      entry.rotation.x,
      entry.rotation.y,
      entry.rotation.z,
      entry.rotation.w,
    ]);
    parts.push(
      `xyz=${vec([entry.translation.x, entry.translation.y, entry.translation.z])} rpy=${vec(rpy)}`,
    );
    if (entry.topic === ATTACHED_TOPIC) {
      parts.push("attached by the user");
    } else if (row.isStatic) {
      parts.push(`static, ${entry.topic}`);
    } else {
      const rate = row.rate != undefined ? `${round(row.rate)} Hz, ` : "";
      parts.push(`${rate}${round(row.age ?? 0)} s ago, ${entry.topic}`);
    }
  }
  const offset = frameOffset(offsets, row.frame);
  if (offset) {
    parts.push(`offset xyz=${vec(offset.xyz)} rpy=${vec(offset.rpy)}`);
  }
  if (row.warnings.length > 0) {
    parts.push(`⚠ ${row.warnings.join(", ")}`);
  }
  return parts.join(" | ");
}

/** The first Transform Tree panel's config: which topics it shows and which are static. */
function transformTreeConfig(actions: CurrentLayoutActions): TransformTreeConfig {
  const configById = actions.getCurrentLayoutState().selectedLayout?.data?.configById ?? {};
  const id = Object.keys(configById).find((key) => getPanelTypeFromId(key) === "TransformTree");
  return (id != undefined ? configById[id] : undefined) ?? {};
}

function offsetsOf(actions: CurrentLayoutActions): TransformOffsets {
  const variables = actions.getCurrentLayoutState().selectedLayout?.data?.globalVariables;
  return parseTransformOffsets(variables?.[TRANSFORM_OFFSETS_VARIABLE]);
}

function vec3Arg(input: Record<string, unknown>, key: string): Vec3 | undefined {
  const value = input[key];
  if (value == undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || value.length !== 3 || !value.every((v) => Number.isFinite(v))) {
    throw new Error(`${key} must be 3 numbers`);
  }
  return value as Vec3;
}

/** get_tf_tree: reads the configured transform topics and describes the tree at the playhead. */
export async function readTfTree(
  getPipeline: () => MessagePipelineContext,
  actions: CurrentLayoutActions,
  input: Record<string, unknown>,
  signal: AbortSignal,
): Promise<string> {
  const { playerState, sortedTopics, getBatchIterator } = getPipeline();
  // A live source reads only the history it kept, and only when asked for it.
  const liveHistory = !isRecordingSource(playerState.capabilities);
  const data = playerState.activeData;
  if (!data) {
    throw new Error("No data source is open");
  }
  const tfTopics = sortedTopics
    .filter((topic) => isTransformSchema(topic.schemaName))
    .map((topic) => topic.name);
  const resolved = resolveTopics(transformTreeConfig(actions), tfTopics).filter(
    (topic) => topic.available,
  );
  const wanted = input.topics == undefined ? undefined : stringList(input, "topics");
  const unknown = wanted?.filter((name) => !tfTopics.includes(name)) ?? [];
  if (unknown.length > 0) {
    throw new Error(
      `Not transform topics: ${unknown.join(", ")}. Transform topics: ${tfTopics.join(", ")}`,
    );
  }
  const topics = resolved.filter((topic) => (wanted ? wanted.includes(topic.name) : topic.visible));

  const now = data.currentTime;
  const windowStart = subtract(now, fromSec(DYNAMIC_WINDOW_S));
  const read = async (
    name: string,
    options: { start?: Time; end?: Time },
    onEvents: (events: Immutable<MessageEvent>[]) => void,
    batchSize = Infinity,
  ) => {
    signal.throwIfAborted();
    const iterator = getBatchIterator(name, { ...options, liveHistory });
    if (!iterator) {
      throw new Error("This data source can't read past messages");
    }
    let batch: Immutable<MessageEvent>[] = [];
    try {
      for await (const result of iterator) {
        signal.throwIfAborted();
        if (result.type === "message-event") {
          batch.push(result.msgEvent);
          if (batch.length >= batchSize) {
            onEvents(batch);
            batch = [];
          }
        }
      }
    } finally {
      await iterator.return?.();
    }
    // A stop while the iterator was waiting ends it without another message.
    signal.throwIfAborted();
    onEvents(batch);
  };
  // Like the Transform Tree panel: static transforms from the whole recording (they are
  // published once, often before the playhead), with the dynamic ones near the playhead on top.
  let state = EMPTY_TRANSFORM_STATE;
  const addStatic = (events: Immutable<MessageEvent>[]) => {
    state = addTransformState(state, events);
  };
  for (const topic of topics.filter((t) => t.isStatic)) {
    await read(topic.name, {}, addStatic, STATIC_BATCH);
  }
  const dynamicEvents: Immutable<MessageEvent>[] = [];
  for (const topic of topics.filter((t) => !t.isStatic)) {
    const start = compare(windowStart, data.startTime) > 0 ? windowStart : data.startTime;
    await read(topic.name, { start, end: now }, (events) => {
      for (const event of events) {
        dynamicEvents.push(event);
      }
    });
  }
  dynamicEvents.sort((a, b) => compare(a.receiveTime, b.receiveTime));
  state = addTransformState(state, dynamicEvents);
  return describeTfTree(
    {
      entries: state.entries,
      topics,
      malformedTopics: state.malformedTopics,
      offsets: offsetsOf(actions),
      unattached: allUnattachedFrames(useUnattachedFramesStore.getState()),
      now: toSec(now),
      start: toSec(data.startTime),
    },
    { focus: optionalString(input, "frame") },
  );
}

/** set_frame_offset: changes one frame in the shared offsets, keeping the others. */
export function setFrameOffset(
  actions: CurrentLayoutActions,
  input: Record<string, unknown>,
): string {
  const frame = stringArg(input, "frame");
  const parent = optionalString(input, "parent");
  if (parent === frame) {
    throw new Error("A frame can't be its own parent");
  }
  const xyz = vec3Arg(input, "xyz");
  const rpy = vec3Arg(input, "rpy");
  const offsets = offsetsOf(actions);
  const previous = frameOffset(offsets, frame);
  const next = withFrameOffset(
    offsets,
    frame,
    input.clear === true
      ? undefined
      : {
          xyz: xyz ?? previous?.xyz ?? [0, 0, 0],
          rpy: rpy ?? previous?.rpy ?? [0, 0, 0],
          parent: parent ?? previous?.parent,
        },
  );
  actions.setGlobalVariables({ [TRANSFORM_OFFSETS_VARIABLE]: next });
  const now = frameOffset(next, frame);
  return now ? `Set ${frame}: ${JSON.stringify(now)}` : `Cleared ${frame}.`;
}
