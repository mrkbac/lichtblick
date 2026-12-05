// SPDX-License-Identifier: MPL-2.0

import { add, fromSec, subtract, Time, toDate, toSec } from "@foxglove/rostime";

import { formatByteSize } from "@lichtblick/den/format";
import { MessagePath, parseMessagePath } from "@lichtblick/message-path";
import { Immutable } from "@lichtblick/suite";
import { simpleGetMessagePathDataItems } from "@lichtblick/suite-base/components/MessagePathSyntax/simpleGetMessagePathDataItems";
import { MessagePipelineContext } from "@lichtblick/suite-base/components/MessagePipeline";
import { isRecordingSource } from "@lichtblick/suite-base/players/constants";
import { PlayerStateActiveData, RecordingFileInfo } from "@lichtblick/suite-base/players/types";
import { isTypedArray } from "@lichtblick/suite-base/types/isTypedArray";

import { AnalysisItem, runInSandbox, transpileAnalysis } from "./sandbox";

/**
 * Text for the model, or text with an image (a data URL) for models that can see, or text with a
 * video for the user only: the chat shows it, the model never gets it.
 */
export type ToolOutput = string | { text: string; image: string } | { text: string; video: Blob };

/**
 * The agent's tools, free of any model provider: a name, a JSON schema and a function that returns
 * text for the model. Times are seconds since the recording's start.
 */
export type AgentTool = {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties: false;
  };
  run: (input: Record<string, unknown>, signal: AbortSignal) => Promise<ToolOutput>;
  /**
   * Changes the app's state without changing data (playback, what it shows, watches), so it
   * doesn't ask, but it isn't read-only either: a read after it may return something new.
   */
  changes?: true;
  /**
   * Set on tools that change something: what the change is. Layout changes run at once, since
   * the chat's Undo takes back all of an answer's changes; `ask` ones (code, screen capture) the
   * user approves first, each time.
   */
  confirm?: (input: Record<string, unknown>) => {
    summary: string;
    detail?: string;
    ask?: true;
  };
};

/** Most text one tool result may hand the model; more is cut with a note. */
const MAX_RESULT_CHARS = 30_000;
const MAX_ARRAY_ITEMS = 10;
const MAX_STRING_CHARS = 300;
const MAX_DEPTH = 8;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 200;
/** run_analysis stops after this, reading included */
const ANALYSIS_TIMEOUT_MS = 60_000;
const BATCH_ITEMS = 1000;
const BATCH_BYTES = 16 * 1024 * 1024;

/**
 * Roughly how much memory a value holds: its binary data and strings, one level deep, where
 * images and point clouds keep theirs.
 * ponytail: shallow estimate, enough for message fields like `data`; recurse if nested blobs show up.
 */
function approxBytes(value: unknown): number {
  if (ArrayBuffer.isView(value)) {
    return value.byteLength;
  }
  if (typeof value === "string") {
    return value.length * 2;
  }
  if (typeof value !== "object" || value == undefined) {
    return 8;
  }
  let bytes = 0;
  for (const field of Object.values(value)) {
    bytes += ArrayBuffer.isView(field)
      ? field.byteLength
      : typeof field === "string"
        ? field.length * 2
        : 8;
  }
  return bytes;
}

/** Shrink a decoded message to something worth reading: long arrays, strings and blobs are cut. */
export function compact(value: unknown, depth = 0): unknown {
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "string") {
    return value.length > MAX_STRING_CHARS
      ? `${value.slice(0, MAX_STRING_CHARS)}…(${value.length} chars)`
      : value;
  }
  if (value == undefined || typeof value !== "object") {
    return value;
  }
  if (depth >= MAX_DEPTH) {
    return "…";
  }
  if (value instanceof Uint8Array || value instanceof Int8Array) {
    // Bytes are images, point clouds or blobs: their numbers mean nothing one by one.
    return `<${value.constructor.name} length ${value.length}>`;
  }
  if (Array.isArray(value) || isTypedArray(value)) {
    // Copy only the items kept: a point cloud's float array can hold millions.
    const { length } = value as ArrayLike<unknown>;
    const head = Array.from(
      (value as { slice: (start: number, end: number) => ArrayLike<unknown> }).slice(
        0,
        MAX_ARRAY_ITEMS,
      ),
      (item) => compact(item, depth + 1),
    );
    return length > MAX_ARRAY_ITEMS
      ? [...head, `…(${length - MAX_ARRAY_ITEMS} more, ${length} total)`]
      : head;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, compact(item, depth + 1)]),
  );
}

/**
 * Whether `value` holds something compact() cut, which can't be written back as it is. A bare "…"
 * or `<Uint8Array length N>` counts only nested in a list or object: alone it may be the user's
 * own text, e.g. a title.
 */
export function isCompacted(value: unknown): boolean {
  if (typeof value === "string") {
    return /…\(\d+ (more, \d+ total|chars)\)$/.test(value);
  }
  return value != undefined && typeof value === "object" && Object.values(value).some(isCutItem);
}

function isCutItem(value: unknown): boolean {
  return (
    (typeof value === "string" && (value === "…" || /^<\w+Array length \d+>$/.test(value))) ||
    isCompacted(value)
  );
}

/** Cut a result that's too long, with `hint` saying how this tool gets the rest. */
export function capText(text: string, hint = "narrow the time range or the message path"): string {
  return text.length > MAX_RESULT_CHARS
    ? `${text.slice(0, MAX_RESULT_CHARS)}\n…(cut at ${MAX_RESULT_CHARS} of ${text.length} chars: ${hint})`
    : text;
}

/** Description of every `time_s` parameter */
export const TIME_S = "Seconds since recording start";

export const round = (n: number): number => Math.round(n * 1000) / 1000;

const REMOTE_SOURCE = "remote-file";

/** What is open: a live connection with its session and kept history, or a recording */
function describeSource({
  name,
  sourceId,
  live,
  data,
}: {
  name: string | undefined;
  sourceId: string | undefined;
  live: boolean;
  data: Pick<Immutable<PlayerStateActiveData>, "liveStats" | "totalBytesReceived">;
}): string[] {
  if (!live) {
    const where =
      sourceId === REMOTE_SOURCE
        ? "remote"
        : sourceId?.endsWith("local-file") === true
          ? "local"
          : sourceId;
    return [`Source: recording ${name ?? ""}${where ? ` (${where})` : ""}`];
  }
  const stats = data.liveStats;
  const connectedS =
    stats?.connectedAtMs != undefined ? Math.max(0, (Date.now() - stats.connectedAtMs) / 1000) : 0;
  return [
    `Source: live ${name ?? ""}${
      connectedS > 0
        ? `, connected ${round(connectedS / 60)} min, ${formatByteSize(data.totalBytesReceived)} received (${formatByteSize(data.totalBytesReceived / connectedS)}/s)`
        : ""
    }`,
    ...(stats
      ? [
          `History kept: ${stats.historyMessages} messages, ${formatByteSize(stats.historyBytes)} of ${formatByteSize(stats.historyLimitBytes)}`,
        ]
      : []),
    "Counts below are so far, and the end time keeps growing.",
  ];
}

/** A recording file's container facts, from its summary: one line, plus one for attachments */
function describeFile(file: Immutable<RecordingFileInfo>): string[] {
  const compressed = file.compression.reduce((sum, group) => sum + group.compressedBytes, 0);
  const uncompressed = file.compression.reduce((sum, group) => sum + group.uncompressedBytes, 0);
  const chunks = file.compression
    .map((group) => `${group.format || "uncompressed"} ${formatByteSize(group.compressedBytes)}`)
    .join(", ");
  const facts = [
    file.sizeBytes != undefined ? formatByteSize(file.sizeBytes) : "size unknown",
    uncompressed > 0
      ? `chunks ${chunks}, ${formatByteSize(uncompressed)} uncompressed (${round(uncompressed / Math.max(1, compressed))}x)`
      : undefined,
    `${file.channels.length} channels, ${file.schemaCount} schemas`,
    `written by ${file.library || "unknown"}`,
    file.footerIndexed === false
      ? "index rebuilt (the file has none or it's incomplete)"
      : undefined,
  ];
  const attachments = file.attachments.map(
    (attachment) =>
      `${attachment.name} (${attachment.mediaType}, ${formatByteSize(attachment.sizeBytes)})`,
  );
  return [
    `File ${file.name ?? ""}${file.topicPrefix ? ` (topics under ${file.topicPrefix})` : ""}: ${facts.filter(Boolean).join("; ")}`,
    ...(attachments.length > 0 ? [`Attachments: ${attachments.join(", ")}`] : []),
  ];
}

export function numberArg(input: Record<string, unknown>, key: string): number | undefined {
  const value = input[key];
  if (value == undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${key} must be a number`);
  }
  return value;
}

export function requiredNumber(input: Record<string, unknown>, key: string): number {
  const value = numberArg(input, key);
  if (value == undefined) {
    throw new Error(`${key} must be a number`);
  }
  return value;
}

export function stringArg(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${key} must be a non-empty string`);
  }
  return value;
}

export function stringList(input: Record<string, unknown>, key: string): string[] {
  const value = input[key];
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((item) => typeof item === "string")
  ) {
    throw new Error(`${key} must be a non-empty list of strings`);
  }
  return value;
}

/**
 * A value models were asked to send as text, read as JSON ("2.5", "true", "[1,0,0]"); the value as
 * it is when it isn't text or isn't JSON.
 */
export function parseJsonText(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

export function optionalString(input: Record<string, unknown>, key: string): string | undefined {
  return input[key] == undefined ? undefined : stringArg(input, key);
}

export function objectArg(input: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = input[key];
  if (value == undefined || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${key} must be an object`);
  }
  return value as Record<string, unknown>;
}

/** Numbers across every message read, so a whole-recording question needs one call. */
type Stats = { count: number; min: number; max: number; sum: number; minAt: number; maxAt: number };

function addStat(stats: Stats | undefined, value: number, at: number): Stats {
  if (!stats) {
    return { count: 1, min: value, max: value, sum: value, minAt: at, maxAt: at };
  }
  stats.count++;
  stats.sum += value;
  if (value < stats.min) {
    stats.min = value;
    stats.minAt = at;
  }
  if (value > stats.max) {
    stats.max = value;
    stats.maxAt = at;
  }
  return stats;
}

export function createAgentTools(getPipeline: () => MessagePipelineContext): AgentTool[] {
  function activeData() {
    const data = getPipeline().playerState.activeData;
    if (!data) {
      throw new Error("No data source is open");
    }
    return data;
  }
  // A live source's start moves as its history drops old messages: a read takes `start` once,
  // so its range and the times it reports share one origin.
  const rel = (time: Time, start = activeData().startTime) => round(toSec(subtract(time, start)));
  const abs = (seconds: number, start = activeData().startTime) => add(start, fromSec(seconds));

  /**
   * Throws when a path of plain fields steps over an array, e.g. /odom.points.x, which reads
   * nothing: with the path that reads every item, /odom.points[:].x.
   */
  function checkArrayStep(message: unknown, parsed: MessagePath): void {
    const names = parsed.messagePath.filter((part) => part.type === "name");
    if (names.length !== parsed.messagePath.length) {
      return;
    }
    let value = message;
    for (const [i, part] of names.entries()) {
      if (Array.isArray(value) || isTypedArray(value)) {
        const fields = (parts: typeof names) => parts.map((p) => `.${p.repr}`).join("");
        const before = `${parsed.topicNameRepr}${fields(names.slice(0, i))}`;
        throw new Error(
          `${before} is an array, so pick its items: ${before}[:]${fields(names.slice(i))} reads every item, [0] the first.`,
        );
      }
      if (value == undefined || typeof value !== "object") {
        return;
      }
      value = (value as Record<string, unknown>)[part.name];
    }
  }

  function parsePath(path: string) {
    const parsed = parseMessagePath(path);
    if (!parsed) {
      throw new Error(`Not a valid message path: ${path}`);
    }
    return parsed;
  }

  const overview: AgentTool = {
    name: "get_overview",
    description:
      "The open data source: its files (size, compression, writer, attachments), metadata, start time, duration, playhead, and every topic with its schema, message count and rate. Call it before reading data unless you already know the topics.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async () => {
      const { sortedTopics, playerState, getMetadata } = getPipeline();
      const data = activeData();
      const duration = toSec(subtract(data.endTime, data.startTime));
      const lines = [
        ...describeSource({
          name: playerState.name,
          sourceId: playerState.urlState?.sourceId,
          live: !isRecordingSource(playerState.capabilities),
          data,
        }),
        ...(data.recordingFiles ?? []).flatMap(describeFile),
        ...getMetadata().map(
          ({ name, metadata }) =>
            `Metadata ${name}: ${Object.entries(metadata)
              .map(([key, value]) => `${key}=${value}`)
              .join(", ")}`,
        ),
        `Start: ${toDate(data.startTime).toISOString()}`,
        `Duration: ${round(duration)} s`,
        `Playhead: ${rel(data.currentTime)} s (${data.isPlaying ? "playing" : "paused"})`,
        `Topics (${sortedTopics.length}): name | schema | messages | Hz`,
      ];
      for (const topic of sortedTopics) {
        const stats = data.topicStats.get(topic.name);
        const span =
          stats?.firstMessageTime && stats.lastMessageTime
            ? toSec(subtract(stats.lastMessageTime, stats.firstMessageTime))
            : duration;
        const hz = stats && span > 0 ? round(stats.numMessages / span) : undefined;
        lines.push(
          `${topic.name} | ${topic.schemaName ?? "?"} | ${stats?.numMessages ?? "?"} | ${hz ?? "?"}`,
        );
      }
      lines.push(
        `check_recording reads every message: bytes per topic and timing problems.${
          playerState.urlState?.sourceId === REMOTE_SOURCE
            ? " For this remote file that downloads all of it."
            : ""
        }`,
      );
      return capText(
        lines.join("\n"),
        "get_schema and get_messages work for any topic you already know",
      );
    },
  };

  const schema: AgentTool = {
    name: "get_schema",
    description:
      "Fields of a schema (from get_overview), including the nested schemas it uses. Use it to write message paths.",
    inputSchema: {
      type: "object",
      properties: {
        schema_name: { type: "string", description: "A schema, or a topic for its schema" },
      },
      required: ["schema_name"],
      additionalProperties: false,
    },
    run: async (input) => {
      const { datatypes, sortedTopics } = getPipeline();
      const written = stringArg(input, "schema_name");
      // Models pass a topic here too; a schema of that name wins.
      const topic = datatypes.has(written)
        ? undefined
        : sortedTopics.find((candidate) => candidate.name === written);
      if (topic && topic.schemaName == undefined) {
        throw new Error(`Topic ${written} has no schema, so its fields are unknown`);
      }
      const root = topic?.schemaName ?? written;
      if (!datatypes.has(root)) {
        throw new Error(`Unknown schema: ${root}`);
      }
      const lines: string[] = topic ? [`Topic ${topic.name} has schema ${root}.`] : [];
      const queue = [root];
      const seen = new Set(queue);
      for (let name = queue.shift(); name != undefined; name = queue.shift()) {
        lines.push(`${name}:`);
        for (const field of datatypes.get(name)?.definitions ?? []) {
          const array = field.isArray === true ? `[${field.arrayLength ?? ""}]` : "";
          const constant = field.isConstant === true ? ` = ${String(field.value)}` : "";
          lines.push(`  ${field.name}: ${field.type}${array}${constant}`);
          if (field.isComplex === true && !seen.has(field.type)) {
            seen.add(field.type);
            queue.push(field.type);
          }
        }
      }
      return capText(lines.join("\n"), "read a nested schema by its own name for the rest");
    },
  };

  const messages: AgentTool = {
    name: "get_messages",
    description: [
      "Read messages of one topic over a time range of the recording, without moving the playhead.",
      "`path` is a message path: a topic, optionally followed by fields, slices and filters,",
      'e.g. "/odom", "/odom.twist.twist.linear.x", "/diagnostics.status[:]{level==2}.name".',
      "Every message in the range is read; up to `limit` values are returned spread evenly over it.",
      "When the path yields numbers, count/min/max/mean over every message in the range are included, not just the returned ones.",
      "Prefer a field path over whole messages: it is far cheaper to read.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: 'Message path, e.g. "/odom.twist.twist.linear.x" or "/odom"',
        },
        start_s: { type: "number", description: "Seconds since start; default 0" },
        end_s: { type: "number", description: "Seconds since start; default the end" },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: MAX_LIMIT,
          description: `Values returned, default ${DEFAULT_LIMIT}`,
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    run: async (input, signal) => {
      const parsed = parsePath(stringArg(input, "path"));
      const data = activeData();
      const startS = Math.max(0, numberArg(input, "start_s") ?? 0);
      const endS = numberArg(input, "end_s") ?? toSec(subtract(data.endTime, data.startTime));
      const limit = Math.min(MAX_LIMIT, Math.max(1, numberArg(input, "limit") ?? DEFAULT_LIMIT));
      const iterator = getPipeline().getBatchIterator(parsed.topicName, {
        start: abs(startS, data.startTime),
        end: abs(endS, data.startTime),
        // Live: what the player keeps of the session; recordings ignore it.
        liveHistory: true,
      });
      if (!iterator) {
        throw new Error(
          "This data source can't read a time range (a live source without kept history can't)",
        );
      }

      // One sample per bucket keeps the samples spread over the range without knowing the count.
      const bucketS = Math.max(endS - startS, 1e-9) / limit;
      const samples = new Map<number, { t: number; value: unknown }>();
      let read = 0;
      let matched = 0;
      let stats: Stats | undefined;
      let sawValue = false;
      try {
        for await (const result of iterator) {
          if (signal.aborted) {
            break;
          }
          if (result.type !== "message-event") {
            continue;
          }
          read++;
          const t = rel(result.msgEvent.receiveTime, data.startTime);
          const values = simpleGetMessagePathDataItems(result.msgEvent, parsed);
          // Until a message has a value: the first may just lack an optional field.
          if (!sawValue) {
            if (values.every((value) => value == undefined)) {
              checkArrayStep(result.msgEvent.message, parsed);
            } else {
              sawValue = true;
            }
          }
          if (values.length === 0) {
            continue;
          }
          matched++;
          for (const value of values) {
            if (typeof value === "number" && Number.isFinite(value)) {
              stats = addStat(stats, value, t);
            }
          }
          const bucket = Math.min(limit - 1, Math.floor((t - startS) / bucketS));
          if (!samples.has(bucket)) {
            // Compact now: a kept sample of a whole image message would hold its megabytes.
            samples.set(bucket, { t, value: compact(values.length === 1 ? values[0] : values) });
          }
        }
      } finally {
        await iterator.return?.();
      }

      const lines = [
        `${read} messages read from ${round(startS)} s to ${round(endS)} s, ${matched} matched the path.`,
      ];
      if (signal.aborted) {
        lines.push("Stopped early: the user cancelled.");
      }
      if (stats) {
        lines.push(
          `Numbers: count ${stats.count}, min ${stats.min} at ${stats.minAt} s, max ${stats.max} at ${stats.maxAt} s, mean ${stats.sum / stats.count}`,
        );
      }
      for (const [, sample] of [...samples].sort(([a], [b]) => a - b)) {
        lines.push(`t=${sample.t} s: ${JSON.stringify(sample.value)}`);
      }
      return capText(lines.join("\n"));
    },
  };

  const messageAt: AgentTool = {
    name: "get_message_at",
    description:
      "The latest message on the path's topic at or before a time, with the path applied. Does not move the playhead.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: 'Message path, e.g. "/odom.pose.pose.position"' },
        time_s: { type: "number", description: TIME_S },
      },
      required: ["path", "time_s"],
      additionalProperties: false,
    },
    run: async (input, signal) => {
      const parsed = parsePath(stringArg(input, "path"));
      const time = requiredNumber(input, "time_s");
      const event = await getPipeline().getMessageAtTime(parsed.topicName, abs(time), signal);
      if (!event) {
        return "No message at or before that time (or this source can't look one up).";
      }
      const values = simpleGetMessagePathDataItems(event, parsed);
      if (values.every((v) => v == undefined)) {
        checkArrayStep(event.message, parsed);
      }
      const value = values.length === 1 ? values[0] : values;
      return capText(
        `t=${rel(event.receiveTime)} s: ${JSON.stringify(compact(value), undefined, 1)}`,
        "use a field path instead of the whole message",
      );
    },
  };

  const timing: AgentTool = {
    name: "get_topic_timing",
    description:
      "Timing of 1 to 3 named topics: message count, typical interval, the largest gaps between consecutive messages (with times), and how many gaps exceed 1.5x the typical interval. Reads timestamps only, so it is cheap even for images and point clouds. Use it for dropouts, gaps, stalls and rate questions about specific topics; for the health of the whole recording use check_recording.",
    inputSchema: {
      type: "object",
      properties: {
        topics: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          description: 'Topic names, e.g. ["/odom"]',
        },
      },
      required: ["topics"],
      additionalProperties: false,
    },
    run: async (input, signal) => {
      const topics = input.topics;
      if (
        !Array.isArray(topics) ||
        topics.length === 0 ||
        !topics.every((t) => typeof t === "string")
      ) {
        throw new Error("topics must be a non-empty list of topic names");
      }
      const lines: string[] = [];
      const origin = activeData().startTime;
      for (const topic of topics) {
        const pipeline = getPipeline();
        // Without decoding when the source can; user-script outputs need the decoding reader.
        const iterator =
          pipeline.getInspectionIterator?.([topic]) ??
          pipeline.getBatchIterator(topic, { liveHistory: true });
        if (!iterator) {
          lines.push(`${topic}: this data source can't read a time range`);
          continue;
        }
        const times: number[] = [];
        try {
          for await (const result of iterator) {
            if (signal.aborted) {
              break;
            }
            if (result.type === "message-event") {
              times.push(toSec(subtract(result.msgEvent.receiveTime, origin)));
            }
          }
        } finally {
          await iterator.return?.();
        }
        times.sort((a, b) => a - b);
        const gaps = times.slice(1).map((t, i) => ({ gap: t - times[i]!, at: times[i]! }));
        if (gaps.length === 0) {
          lines.push(`${topic}: ${times.length} messages, too few to judge timing`);
          continue;
        }
        const median = [...gaps].sort((a, b) => a.gap - b.gap)[Math.floor(gaps.length / 2)]!.gap;
        const late = gaps.filter((g) => g.gap > median * 1.5);
        const largest = [...gaps].sort((a, b) => b.gap - a.gap).slice(0, 5);
        lines.push(
          [
            `${topic}: ${times.length} messages from ${round(times[0]!)} s to ${round(times.at(-1)!)} s`,
            `typical interval ${round(median * 1000)} ms (${median > 0 ? round(1 / median) : "?"} Hz)`,
            `${late.length} gaps over 1.5x that`,
            `largest: ${largest.map((g) => `${round(g.gap * 1000)} ms after ${round(g.at)} s`).join(", ")}`,
          ].join("; "),
        );
      }
      return capText(lines.join("\n"), "ask for fewer topics per call");
    },
  };

  const seek: AgentTool = {
    name: "seek",
    changes: true,
    description: "Move the playhead so every panel shows that moment.",
    inputSchema: {
      type: "object",
      properties: { time_s: { type: "number", description: TIME_S } },
      required: ["time_s"],
      additionalProperties: false,
    },
    run: async (input) => {
      const { seekPlayback } = getPipeline();
      if (!seekPlayback) {
        throw new Error("This data source can't seek");
      }
      const time = requiredNumber(input, "time_s");
      seekPlayback(abs(time));
      return `Playhead at ${time} s`;
    },
  };

  const playback: AgentTool = {
    name: "set_playing",
    changes: true,
    description: "Start or pause playback.",
    inputSchema: {
      type: "object",
      properties: { playing: { type: "boolean", description: "true plays, false pauses" } },
      required: ["playing"],
      additionalProperties: false,
    },
    run: async (input) => {
      if (typeof input.playing !== "boolean") {
        throw new Error("playing must be true or false");
      }
      const { startPlayback, pausePlayback } = getPipeline();
      const action = input.playing ? startPlayback : pausePlayback;
      if (!action) {
        throw new Error("This data source has no playback controls");
      }
      action();
      return input.playing ? "Playing" : "Paused";
    },
  };

  const analysis: AgentTool = {
    name: "run_analysis",
    description: [
      "Run your own JavaScript over every value of some message paths in a time range, for questions the other tools can't answer:",
      "counting events, durations above a threshold, distances, correlations between topics.",
      "`code` is TypeScript or JavaScript, with no imports or exports. It defines `function process(value, path, t)`, called for each value (t: seconds since start),",
      "and `function finish()`, whose JSON-serializable return value is the result. Keep state in top-level variables.",
      "Values come path by path, each in time order. The code runs sandboxed: no network, no DOM, 60 s at most.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        paths: { type: "array", items: { type: "string" }, description: "Message paths to read" },
        code: {
          type: "string",
          description: "Source defining process(value, path, t) and finish(), as described above",
        },
        start_s: { type: "number", description: "Seconds since start; default 0" },
        end_s: { type: "number", description: "Seconds since start; default the end" },
      },
      required: ["paths", "code"],
      additionalProperties: false,
    },
    run: async (input, signal) => {
      const paths = Array.isArray(input.paths)
        ? input.paths.filter((path): path is string => typeof path === "string")
        : [];
      if (paths.length === 0) {
        throw new Error("paths must list at least one message path");
      }
      const parsed = paths.map(parsePath);
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(ANALYSIS_TIMEOUT_MS)]);
      // Before reading any data, so code that doesn't compile fails at once.
      const code = await transpileAnalysis(stringArg(input, "code"), deadline);
      const data = activeData();
      const startS = Math.max(0, numberArg(input, "start_s") ?? 0);
      const endS = numberArg(input, "end_s") ?? toSec(subtract(data.endTime, data.startTime));
      let read = 0;
      async function* items(): AsyncGenerator<AnalysisItem[]> {
        for (const [i, path] of parsed.entries()) {
          const iterator = getPipeline().getBatchIterator(path.topicName, {
            start: abs(startS, data.startTime),
            end: abs(endS, data.startTime),
            liveHistory: true,
          });
          if (!iterator) {
            throw new Error(
              "This data source can't read a time range (a live source without kept history can't)",
            );
          }
          let batch: AnalysisItem[] = [];
          let batchBytes = 0;
          try {
            for await (const result of iterator) {
              if (result.type !== "message-event") {
                continue;
              }
              // A slow source or a topic with few values must not outlast Stop or the time limit.
              if (deadline.aborted) {
                throw new Error(
                  signal.aborted
                    ? "Stopped"
                    : `The analysis took longer than ${ANALYSIS_TIMEOUT_MS / 1000} s`,
                );
              }
              read++;
              const t = rel(result.msgEvent.receiveTime, data.startTime);
              for (const value of simpleGetMessagePathDataItems(result.msgEvent, path)) {
                batch.push({ path: paths[i]!, t, value });
                batchBytes += approxBytes(value);
                // A path like /samples[:] can give a million values from one message, and a
                // whole image message is megabytes: cap a batch by both.
                if (batch.length >= BATCH_ITEMS || batchBytes >= BATCH_BYTES) {
                  yield batch;
                  batch = [];
                  batchBytes = 0;
                }
              }
            }
          } finally {
            await iterator.return?.();
          }
          if (batch.length > 0) {
            yield batch;
          }
        }
      }
      const result = await runInSandbox(code, items(), signal, ANALYSIS_TIMEOUT_MS);
      return capText(
        `${read} messages read. Result: ${result}`,
        "return a smaller result from finish()",
      );
    },
  };

  return [overview, schema, messages, timing, messageAt, seek, playback, analysis];
}
