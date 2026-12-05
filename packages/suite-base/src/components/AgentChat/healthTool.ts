// SPDX-License-Identifier: MPL-2.0

import { subtract, Time, toSec } from "@foxglove/rostime";

import { formatByteSize } from "@lichtblick/den/format";
import { MessagePipelineContext } from "@lichtblick/suite-base/components/MessagePipeline";
import {
  BUCKET_COUNT,
  inspectSourceTopics,
  TopicInspection,
} from "@lichtblick/suite-base/panels/DataSourceInfo/inspection";
import { isRecordingSource, PLAYER_CAPABILITIES } from "@lichtblick/suite-base/players/constants";

import { AgentTool, capText, round, stringList } from "./tools";

/** A gap this many median intervals long is worth reporting. */
const GAP_FACTOR = 3;
/** A stretch of the recording at under this share of a topic's usual rate is a rate drop. */
const DROP_SHARE = 0.5;
/** Starting or ending this many seconds apart from the recording is worth reporting. */
const EDGE_S = 1;

/**
 * What stands out in a recording's timing, per topic: no messages, late starts and early ends,
 * gaps, stretches at a lower rate, duplicate timestamps and jitter. One line per finding, then the
 * rate of every topic.
 */
export function describeHealth(
  results: ReadonlyMap<string, TopicInspection>,
  start: Time,
  end: Time,
): string {
  const durationS = toSec(subtract(end, start));
  const rel = (time: Time) => round(toSec(subtract(time, start)));
  const findings: string[] = [];
  const rates: string[] = [];

  for (const [name, topic] of results) {
    const timing = topic.timing;
    rates.push(
      `${name} | ${topic.count} | ${timing?.medianHz != undefined ? round(timing.medianHz) : "-"} | ${formatByteSize(topic.bytes)} | ${topic.count > 0 ? formatByteSize(topic.bytes / topic.count) : "-"}`,
    );
    if (topic.count === 0 || topic.first == undefined || topic.last == undefined) {
      findings.push(`${name}: no messages`);
      continue;
    }
    // A single message is usually static data (calibration, a map), sent once by design.
    const once = topic.count === 1;
    if (!once && rel(topic.first) > EDGE_S) {
      findings.push(`${name}: first message at [${rel(topic.first)} s](#t=${rel(topic.first)})`);
    }
    if (!once && durationS - rel(topic.last) > EDGE_S) {
      findings.push(`${name}: last message at [${rel(topic.last)} s](#t=${rel(topic.last)})`);
    }
    // Messages that all share one time have no median interval, but still count here.
    if (timing != undefined && timing.duplicateTimestamps > 0) {
      findings.push(`${name}: ${timing.duplicateTimestamps} messages share a timestamp`);
    }
    const medianNs = timing?.medianIntervalNs;
    if (timing == undefined || medianNs == undefined || medianNs <= 0) {
      continue;
    }
    const gaps = topic.largestIntervals.filter(
      (gap) => Number(gap.nanoseconds) > GAP_FACTOR * medianNs,
    );
    for (const gap of gaps) {
      const at = rel(gap.start);
      findings.push(
        `${name}: ${round(Number(gap.nanoseconds) / 1e9)} s gap after [${at} s](#t=${at}) (usually ${round(medianNs / 1e6)} ms)`,
      );
    }
    // Rate drops: stretches inside the topic's own span with far fewer messages than its rate.
    const bucketS = durationS / BUCKET_COUNT;
    const expected = (1e9 / medianNs) * bucketS;
    if (expected >= 4) {
      const firstBucket = Math.floor(rel(topic.first) / bucketS) + 1;
      const lastBucket = Math.ceil(rel(topic.last) / bucketS) - 2;
      const low: number[] = [];
      for (let i = firstBucket; i <= lastBucket; i++) {
        if ((topic.buckets[i] ?? 0) < expected * DROP_SHARE) {
          low.push(i);
        }
      }
      for (const run of runs(low)) {
        const from = round(run[0]! * bucketS);
        const to = round((run.at(-1)! + 1) * bucketS);
        const counts = run.map((i) => topic.buckets[i] ?? 0);
        // Rounded times can be equal for short buckets: divide by the exact span.
        const hz = round(counts.reduce((sum, n) => sum + n, 0) / (run.length * bucketS));
        findings.push(
          `${name}: ${hz} Hz from [${from} s](#t=${from}) to [${to} s](#t=${to}) (usually ${round(timing.medianHz ?? 0)} Hz)`,
        );
      }
    }
    if (timing.jitterNs > medianNs / 2) {
      findings.push(
        `${name}: irregular timing, jitter ${round(timing.jitterNs / 1e6)} ms against ${round(medianNs / 1e6)} ms intervals`,
      );
    }
  }

  const all = [...results.values()];
  const bytes = all.reduce((sum, topic) => sum + topic.bytes, 0);
  const estimated = all.some((topic) => topic.estimatedBytes);
  return capText(
    [
      `Checked ${results.size} topics over ${round(durationS)} s.`,
      findings.length === 0 ? "No timing problems found." : `Findings (${findings.length}):`,
      ...findings,
      "",
      `Messages take ${formatByteSize(bytes)} uncompressed${estimated ? " (some sizes estimated from decoded messages)" : ""}.`,
      "Topic | messages | median Hz | bytes | bytes per message",
      ...rates,
    ].join("\n"),
    "pass fewer topics",
  );
}

/** Consecutive numbers grouped: [1,2,3,7,8] -> [[1,2,3],[7,8]] */
function runs(values: number[]): number[][] {
  const result: number[][] = [];
  for (const value of values) {
    const last = result.at(-1);
    if (last?.at(-1) === value - 1) {
      last.push(value);
    } else {
      result.push([value]);
    }
  }
  return result;
}

export function createHealthTool(getPipeline: () => MessagePipelineContext): AgentTool {
  return {
    name: "check_recording",
    description:
      "Read every message of the recording once: bytes per topic (uncompressed) and timing problems (topics with no messages, late starts or early ends, gaps, stretches at a lower rate, duplicate timestamps, jitter), with times. Compressed sizes per topic don't exist: chunks mix topics. Use it for sizes per topic, data quality, dropouts or problems in general.",
    inputSchema: {
      type: "object",
      properties: {
        topics: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          description: "Topics to check; omit for all",
        },
      },
      additionalProperties: false,
    },
    run: async (input, signal) => {
      const { playerState, sortedTopics, getBatchIterator, getInspectionIterator } = getPipeline();
      const live = !isRecordingSource(playerState.capabilities);
      const data = playerState.activeData;
      if (!data) {
        throw new Error("No data source is open");
      }
      if (live && !playerState.capabilities.includes(PLAYER_CAPABILITIES.liveHistory)) {
        throw new Error("This live source keeps no history, so there is nothing to check.");
      }
      if (live && data.liveStats?.historyMessages === 0) {
        throw new Error("This live source has kept no messages yet.");
      }
      const names =
        input.topics == undefined
          ? sortedTopics.map((topic) => topic.name)
          : stringList(input, "topics");
      const unknown = names.filter((name) => !sortedTopics.some((topic) => topic.name === name));
      if (unknown.length > 0) {
        throw new Error(`Unknown topics: ${unknown.join(", ")}`);
      }
      const results = new Map<string, TopicInspection>();
      await inspectSourceTopics({
        // Live: read the history the player keeps, which is what the check covers.
        pipeline: live
          ? {
              getBatchIterator: (topic, options) =>
                getBatchIterator(topic, { ...options, liveHistory: true }),
            }
          : { getBatchIterator, getInspectionIterator },
        topics: sortedTopics,
        names,
        start: data.startTime,
        end: data.endTime,
        signal,
        onProgress: () => {},
        onResult: (found) => {
          for (const [name, inspection] of found) {
            results.set(name, inspection);
          }
        },
      });
      const text = describeHealth(results, data.startTime, data.endTime);
      return live
        ? `Live: this covers only the history kept so far, not the whole session.\n${text}`
        : text;
    },
  };
}
