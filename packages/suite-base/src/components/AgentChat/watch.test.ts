// SPDX-License-Identifier: MPL-2.0

import { MessageEvent } from "@lichtblick/suite-base/players/types";

import {
  addWatch,
  canWake,
  clearWatches,
  MAX_WAKES,
  observe,
  stopAgent,
  takeWake,
  useWatches,
  WAKE_WINDOW_MS,
  Watch,
} from "./watch";

function event(sec: number, message: unknown, topic = "/a"): MessageEvent {
  return {
    topic,
    receiveTime: { sec: 100 + sec, nsec: 0 },
    message,
    schemaName: "S",
    sizeInBytes: 0,
  };
}

function watch(input: Partial<Parameters<typeof addWatch>[0]> = {}): Watch {
  return addWatch({ path: "/a.x", repeat: false, cooldownS: 30, instruction: "say it", ...input });
}

/** Feeds events to the store's watches, like a pipeline frame. */
function feed(...events: MessageEvent[]): Watch[] {
  const next = observe(useWatches.getState().watches, events);
  useWatches.setState({ watches: next });
  return next;
}

describe("watch conditions", () => {
  beforeEach(() => {
    clearWatches();
    useWatches.setState({ wakes: [], nextId: 1 });
  });

  it("compares the path's values with op and value", () => {
    watch({ compare: { op: ">", value: 2 } });
    expect(feed(event(1, { x: 1 }), event(2, { x: 2 }))[0]!.pending).toBeUndefined();
    const [fired] = feed(event(3, { x: 2.5 }));
    expect(fired!.pending).toMatchObject({ count: 1, firstAt: 103_000, lastValue: 2.5 });
  });

  it("supports message path filters and any message on a topic", () => {
    watch({ path: "/a.items[:]{level==2}.name" });
    watch({ path: "/b" });
    const [filtered, any] = feed(
      event(1, { items: [{ level: 1, name: "ok" }] }),
      event(2, { items: [{ level: 2, name: "bad" }] }),
      event(3, {}, "/b"),
    );
    expect(filtered!.pending).toMatchObject({ count: 1, lastValue: "bad" });
    expect(any!.pending).toMatchObject({ count: 1, firstAt: 103_000 });
  });

  it("compares strings and booleans by equality, never across types", () => {
    watch({ compare: { op: "==", value: "error" } });
    watch({ compare: { op: ">", value: 1 } });
    const [text, number] = feed(event(1, { x: "error" }), event(2, { x: "2" }));
    expect(text!.pending?.count).toBe(1);
    expect(number!.pending).toBeUndefined();
  });

  it("matches a string field against a value that reads as a number or boolean", () => {
    // The tool reads value "42" as the number 42; the field holds the text "42".
    watch({ compare: { op: "==", value: 42 } });
    watch({ compare: { op: "==", value: true } });
    const [text, flag] = feed(event(1, { x: "42" }), event(2, { x: "true" }));
    expect(text!.pending?.count).toBe(1);
    expect(flag!.pending?.count).toBe(1);
  });

  it("refuses a compare on whole messages, which could never match", () => {
    expect(() => watch({ path: "/a", compare: { op: ">", value: 2 } })).toThrow("/a.field");
  });

  it("compares bigint fields exactly", () => {
    watch({ compare: { op: ">", value: 9007199254740992 } });
    watch({ compare: { op: "==", value: 9007199254740992 } });
    const [greater, equal] = feed(event(1, { x: 9007199254740993n }), event(2, { x: Number.NaN }));
    expect(greater!.pending?.count).toBe(1);
    expect(equal!.pending).toBeUndefined();
  });

  it("never matches NaN, as field or target", () => {
    watch({ compare: { op: "==", value: Number.NaN } });
    expect(feed(event(1, { x: 1 }), event(2, { x: Number.NaN }))[0]!.pending).toBeUndefined();
  });

  it("refuses modifiers it would not apply", () => {
    expect(() => watch({ path: "/a.x.@derivative" })).toThrow("modifiers");
    expect(() => watch({ path: "/a{id==$robot}.x" })).toThrow("$variables");
    expect(() => watch({ path: "/a.list[$i].x" })).toThrow("$variables");
  });

  it("ignores messages from before the watch was set", () => {
    watch({ path: "/a", after: { sec: 105, nsec: 0 } });
    expect(feed(event(5, {}))[0]!.pending).toBeUndefined();
    expect(feed(event(6, {}))[0]!.pending?.count).toBe(1);
  });

  it("batches fast matches into one wake with a summary", () => {
    watch({ compare: { op: ">", value: 0 }, repeat: true });
    feed(...Array.from({ length: 100 }, (_, i) => event(i / 100, { x: i + 1 })));
    const text = takeWake(0);
    expect(text).toContain("matched 100 times");
    expect(text).toContain("min 1, max 100");
    expect(text).toContain("add it again");
    expect(useWatches.getState().watches[0]).toMatchObject({ fired: 1, pending: undefined });
  });
});

describe("waking the agent", () => {
  beforeEach(() => {
    clearWatches();
    useWatches.setState({ wakes: [], nextId: 1 });
  });

  it("ends a once-watch after it wakes the agent", () => {
    watch({ path: "/a" });
    expect(takeWake(0)).toBeUndefined();
    feed(event(1, {}));
    expect(takeWake(0)).toContain("Watch #1 fired");
    expect(useWatches.getState().watches).toEqual([]);
  });

  it("wakes a repeating watch at most once per cooldown", () => {
    watch({ path: "/a", repeat: true, cooldownS: 10 });
    feed(event(1, {}));
    expect(takeWake(0)).toBeDefined();
    feed(event(2, {}));
    expect(takeWake(9_999)).toBeUndefined();
    expect(takeWake(10_000)).toBeDefined();
  });

  it("limits wakes across all watches", () => {
    const now = 1_000_000;
    const full = Array.from({ length: MAX_WAKES }, (_, i) => now - i);
    expect(canWake(full, now)).toBe(false);
    expect(canWake(full, now + WAKE_WINDOW_MS)).toBe(true);

    watch({ path: "/a" });
    feed(event(1, {}));
    useWatches.setState({ wakes: full });
    expect(takeWake(now)).toBeUndefined();
    // The match waits, not lost.
    expect(useWatches.getState().watches[0]!.pending?.count).toBe(1);
  });

  it("ends every watch on Stop, so none wakes the stopped agent again", () => {
    watch({ path: "/a", repeat: true });
    feed(event(1, {}));
    const controller = new AbortController();
    stopAgent(controller);
    expect(controller.signal.aborted).toBe(true);
    expect(useWatches.getState().watches).toEqual([]);
    expect(takeWake(Date.now())).toBeUndefined();
  });

  it("keeps a cooldown of at least a few seconds", () => {
    expect(watch({ cooldownS: 0 }).cooldownS).toBeGreaterThan(0);
  });
});
