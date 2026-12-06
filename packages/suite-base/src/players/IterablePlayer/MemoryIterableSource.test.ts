// SPDX-License-Identifier: MPL-2.0

import { fromSec } from "@foxglove/rostime";

import { MessageEvent } from "@digitalis/suite-base/players/types";

import { MemoryIterableSource } from "./MemoryIterableSource";

const event = (topic: string, sec: number): MessageEvent => ({
  topic,
  schemaName: "Schema",
  receiveTime: fromSec(sec),
  message: { sec },
  sizeInBytes: 10,
});

const source = () =>
  new MemoryIterableSource({
    topics: [
      { name: "/a", schemaName: "Schema" },
      { name: "/b", schemaName: "Schema" },
    ],
    // Out of order on purpose: the source sorts.
    messages: [event("/a", 3), event("/b", 1), event("/a", 1), event("/a", 2)],
  });

describe("MemoryIterableSource", () => {
  it("reports the range, stats and a definition for each schema", async () => {
    const init = await source().initialize();
    expect(init.start).toEqual(fromSec(1));
    expect(init.end).toEqual(fromSec(3));
    expect(init.topicStats.get("/a")).toEqual({
      numMessages: 3,
      firstMessageTime: fromSec(1),
      lastMessageTime: fromSec(3),
    });
    expect(init.datatypes.has("Schema")).toBe(true);
  });

  it("iterates the selected topics in time order within the range", async () => {
    const seen = [];
    for await (const item of source().messageIterator({
      topics: new Map([["/a", { topic: "/a" }]]),
      start: fromSec(2),
      end: fromSec(3),
    })) {
      if (item.type === "message-event") {
        seen.push(item.msgEvent.receiveTime.sec);
      }
    }
    expect(seen).toEqual([2, 3]);
  });

  it("builds a lazy message only when it's read", async () => {
    const load = vi.fn(() => ({ big: true }));
    const lazy = new MemoryIterableSource({
      topics: [{ name: "/img", schemaName: "Schema" }],
      messages: [
        { topic: "/img", schemaName: "Schema", receiveTime: fromSec(1), sizeInBytes: 10, load },
        { topic: "/img", schemaName: "Schema", receiveTime: fromSec(2), sizeInBytes: 10, load },
      ],
    });
    await lazy.initialize();
    expect(load).not.toHaveBeenCalled();
    const events = await lazy.getBackfillMessages({
      topics: new Map([["/img", { topic: "/img" }]]),
      time: fromSec(5),
    });
    expect(events.map((e) => e.message)).toEqual([{ big: true }]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("backfills each topic's latest message at or before the time, in time order", async () => {
    const events = await source().getBackfillMessages({
      topics: new Map([
        ["/a", { topic: "/a" }],
        ["/b", { topic: "/b" }],
      ]),
      time: fromSec(2),
    });
    expect(events.map((e) => [e.topic, e.receiveTime.sec])).toEqual([
      ["/b", 1],
      ["/a", 2],
    ]);
  });
});
