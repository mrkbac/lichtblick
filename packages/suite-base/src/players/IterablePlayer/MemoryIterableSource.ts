// SPDX-License-Identifier: MPL-2.0

import { compare, Time, toNanoSec } from "@foxglove/rostime";
import * as _ from "lodash-es";

import { Immutable } from "@digitalis/suite";
import { MessageEvent, Topic, TopicStats } from "@digitalis/suite-base/players/types";
import { RosDatatypes } from "@digitalis/suite-base/types/RosDatatypes";

import {
  GetBackfillMessagesArgs,
  IDeserializedIterableSource,
  Initialization,
  IteratorResult,
  MessageIteratorArgs,
} from "./IIterableSource";

/** A message built when the player reads it, for data too big to hold (e.g. generated images). */
export type LazyMessageEvent = Omit<MessageEvent, "message"> & { load: () => unknown };

export function loadMessage(event: MessageEvent | LazyMessageEvent): MessageEvent {
  if (!("load" in event)) {
    return event;
  }
  const { load, ...rest } = event;
  return { ...rest, message: load() };
}

export type MemoryRecording = {
  topics: readonly Topic[];
  /** Any order: the source sorts them by receive time. */
  messages: readonly (MessageEvent | LazyMessageEvent)[];
  datatypes?: RosDatatypes;
  /** Defaults to the first message's receive time. */
  start?: Time;
  /** Defaults to the last message's receive time. */
  end?: Time;
};

/**
 * A small recording held in memory, already deserialized: lets the real player play, seek and
 * scan generated data (e.g. the panel guide's demos) the same way it reads a file.
 */
export class MemoryIterableSource implements IDeserializedIterableSource {
  public readonly sourceType = "deserialized";
  #recording: MemoryRecording;
  #messages: (MessageEvent | LazyMessageEvent)[];
  /** Each topic's messages in time order, so backfill finds the latest by binary search. */
  #byTopic = new Map<string, (MessageEvent | LazyMessageEvent)[]>();

  public constructor(recording: MemoryRecording) {
    this.#recording = recording;
    this.#messages = [...recording.messages].sort((a, b) => compare(a.receiveTime, b.receiveTime));
    for (const event of this.#messages) {
      const list = this.#byTopic.get(event.topic);
      if (list) {
        list.push(event);
      } else {
        this.#byTopic.set(event.topic, [event]);
      }
    }
  }

  public async initialize(): Promise<Initialization> {
    const messages = this.#messages;
    const zero = { sec: 0, nsec: 0 };
    const topicStats = new Map<string, TopicStats>();
    for (const { topic, receiveTime } of messages) {
      const stats = topicStats.get(topic);
      if (stats) {
        stats.numMessages++;
        stats.lastMessageTime = receiveTime;
      } else {
        topicStats.set(topic, {
          numMessages: 1,
          firstMessageTime: receiveTime,
          lastMessageTime: receiveTime,
        });
      }
    }
    const datatypes: RosDatatypes = new Map(this.#recording.datatypes);
    for (const { schemaName } of this.#recording.topics) {
      if (schemaName != undefined && !datatypes.has(schemaName)) {
        datatypes.set(schemaName, { definitions: [] });
      }
    }
    return {
      start: this.#recording.start ?? messages[0]?.receiveTime ?? zero,
      end: this.#recording.end ?? messages[messages.length - 1]?.receiveTime ?? zero,
      topics: [...this.#recording.topics],
      topicStats,
      datatypes,
      profile: undefined,
      indexedBackfill: true,
      publishersByTopic: new Map(),
      alerts: [],
    };
  }

  public async *messageIterator(
    args: Immutable<MessageIteratorArgs>,
  ): AsyncIterableIterator<Readonly<IteratorResult>> {
    for (const msgEvent of this.#messages) {
      if (args.start && compare(msgEvent.receiveTime, args.start) < 0) {
        continue;
      }
      if (args.end && compare(msgEvent.receiveTime, args.end) > 0) {
        return;
      }
      if (args.topics.has(msgEvent.topic)) {
        yield { type: "message-event", msgEvent: loadMessage(msgEvent) };
      }
    }
  }

  public async getBackfillMessages(
    args: Immutable<GetBackfillMessagesArgs>,
  ): Promise<MessageEvent[]> {
    const latest: (MessageEvent | LazyMessageEvent)[] = [];
    for (const topic of args.topics.keys()) {
      const list = this.#byTopic.get(topic) ?? [];
      // The first message after `time`; the one before it is the topic's latest.
      const after = _.sortedLastIndexBy<{ receiveTime: Time }>(
        list,
        { receiveTime: args.time },
        (event) => toNanoSec(event.receiveTime),
      );
      if (after > 0) {
        latest.push(list[after - 1]!);
      }
    }
    return latest.sort((a, b) => compare(a.receiveTime, b.receiveTime)).map(loadMessage);
  }
}
