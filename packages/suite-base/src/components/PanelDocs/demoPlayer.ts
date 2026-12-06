// SPDX-License-Identifier: MPL-2.0

import { compare, fromMillis, Time } from "@foxglove/rostime";

import { Immutable, ParameterValue } from "@digitalis/suite";
import { IterablePlayer } from "@digitalis/suite-base/players/IterablePlayer";
import {
  LazyMessageEvent,
  loadMessage,
  MemoryIterableSource,
  MemoryRecording,
} from "@digitalis/suite-base/players/IterablePlayer/MemoryIterableSource";
import { PLAYER_CAPABILITIES } from "@digitalis/suite-base/players/constants";
import {
  AdvertiseOptions,
  MessageEvent,
  Player,
  PlayerPresence,
  PlayerState,
  PublishPayload,
  SubscribePayload,
  Topic,
} from "@digitalis/suite-base/players/types";
import { RosDatatypes } from "@digitalis/suite-base/types/RosDatatypes";

/** A pretend robot connection, for panels that talk to one (parameters, publishing, services). */
export type DemoConnection = {
  parameters?: ReadonlyMap<string, ParameterValue>;
  /** Answers service calls; throw for an unknown service. */
  callService?: (service: string, request: unknown) => Promise<unknown>;
  /** The ROS graph: which nodes publish and subscribe to each topic. */
  publishedTopics?: ReadonlyMap<string, ReadonlySet<string>>;
  subscribedTopics?: ReadonlyMap<string, ReadonlySet<string>>;
};

/** A demo's sample data: a small recording, or with `connection`, a live robot. */
export type DemoData = Partial<MemoryRecording> & {
  /** Where the demo opens; the recording's start when unset. */
  currentTime?: Time;
  connection?: DemoConnection;
};

/**
 * The player for a demo: the real recording player on `data`, so the demo plays, seeks and scans
 * like a file; or for a connection, a small live player that keeps parameters, answers services and
 * sends published messages back on their topic, so other panels show them.
 */
export function createDemoPlayer(data: DemoData): Player {
  if (data.connection) {
    return new DemoConnectionPlayer(data, data.connection);
  }
  return new IterablePlayer({
    source: new MemoryIterableSource({
      topics: data.topics ?? [],
      messages: data.messages ?? [],
      datatypes: data.datatypes,
      start: data.start,
      end: data.end,
    }),
    name: "Sample data",
    sourceId: "demo",
  });
}

class DemoConnectionPlayer implements Player {
  #listener?: (state: PlayerState) => Promise<void>;
  #connection: DemoConnection;
  #topics: Topic[];
  /** Copied once: panels memoize on the map, so a new one each state would rerun their effects. */
  #datatypes: RosDatatypes;
  #parameters: Map<string, ParameterValue>;
  /** The last message on each topic, sent to panels that subscribe later. */
  #latest = new Map<string, MessageEvent | LazyMessageEvent>();
  #subscribed = new Set<string>();
  #pending: MessageEvent[] = [];
  #publishers: AdvertiseOptions[] = [];
  #startTime = fromMillis(Date.now());
  #totalBytes = 0;
  #closed = false;
  /** The listener is rendering a state; changes meanwhile go out in one state after it. */
  #emitting = false;
  #changed = false;

  public constructor(data: DemoData, connection: DemoConnection) {
    this.#connection = connection;
    this.#topics = [...(data.topics ?? [])];
    this.#datatypes = new Map(data.datatypes);
    this.#parameters = new Map(connection.parameters);
    for (const event of data.messages ?? []) {
      const latest = this.#latest.get(event.topic);
      if (!latest || compare(event.receiveTime, latest.receiveTime) >= 0) {
        this.#latest.set(event.topic, event);
      }
    }
  }

  public setListener(listener: (state: PlayerState) => Promise<void>): void {
    this.#listener = listener;
    this.#emit();
  }

  public close(): void {
    this.#closed = true;
  }

  public setSubscriptions(subscriptions: Immutable<SubscribePayload[]>): void {
    const topics = new Set(subscriptions.map((sub) => sub.topic));
    for (const topic of topics) {
      const latest = this.#latest.get(topic);
      if (!this.#subscribed.has(topic) && latest) {
        // On the live clock, after what was already sent; the payload keeps its own stamps.
        this.#pending.push({ ...loadMessage(latest), receiveTime: fromMillis(Date.now()) });
      }
    }
    this.#subscribed = topics;
    this.#emit();
  }

  public setPublishers(publishers: AdvertiseOptions[]): void {
    this.#publishers = publishers;
    for (const { topic, schemaName } of publishers) {
      const existing = this.#topics.find((t) => t.name === topic);
      if (existing?.schemaName !== schemaName) {
        // A publisher that changed its schema replaces the topic's entry.
        this.#topics = [
          ...this.#topics.filter((t) => t.name !== topic),
          { name: topic, schemaName },
        ];
      }
    }
    this.#emit();
  }

  public setParameter(key: string, value: ParameterValue): void {
    this.#parameters = new Map(this.#parameters).set(key, value);
    this.#emit();
  }

  public publish({ topic, msg }: PublishPayload): void {
    const event: MessageEvent = {
      topic,
      schemaName:
        this.#publishers.find((pub) => pub.topic === topic)?.schemaName ??
        this.#topics.find((existing) => existing.name === topic)?.schemaName ??
        "",
      receiveTime: fromMillis(Date.now()),
      message: msg,
      sizeInBytes: JSON.stringify(msg)?.length ?? 0,
    };
    this.#latest.set(topic, event);
    if (this.#subscribed.has(topic)) {
      this.#pending.push(event);
    }
    this.#emit();
  }

  public async callService(service: string, request: unknown): Promise<unknown> {
    if (!this.#connection.callService) {
      throw new Error(`Service "${service}" does not exist`);
    }
    return await this.#connection.callService(service, request);
  }

  public getBatchIterator(): undefined {
    return undefined;
  }

  #emit(): void {
    const listener = this.#listener;
    if (this.#closed || !listener) {
      return;
    }
    if (this.#emitting) {
      this.#changed = true;
      return;
    }
    this.#emitting = true;
    void listener(this.#state()).finally(() => {
      this.#emitting = false;
      if (this.#changed) {
        this.#changed = false;
        this.#emit();
      }
    });
  }

  #state(): PlayerState {
    const messages = this.#pending;
    this.#pending = [];
    this.#totalBytes += messages.reduce((sum, event) => sum + event.sizeInBytes, 0);
    const now = fromMillis(Date.now());
    const connection = this.#connection;
    const capabilities: PlayerState["capabilities"] = [PLAYER_CAPABILITIES.advertise];
    if (connection.parameters) {
      capabilities.push(PLAYER_CAPABILITIES.getParameters, PLAYER_CAPABILITIES.setParameters);
    }
    if (connection.callService) {
      capabilities.push(PLAYER_CAPABILITIES.callServices);
    }
    return {
      playerId: "demo-connection",
      name: "Sample robot",
      presence: PlayerPresence.PRESENT,
      progress: {},
      capabilities,
      profile: "ros2",
      activeData: {
        messages,
        totalBytesReceived: this.#totalBytes,
        startTime: this.#startTime,
        currentTime: now,
        endTime: now,
        isPlaying: true,
        speed: 1,
        lastSeekTime: 0,
        topics: this.#topics,
        topicStats: new Map(),
        datatypes: this.#datatypes,
        parameters: connection.parameters ? this.#parameters : undefined,
        publishedTopics: connection.publishedTopics && toMutable(connection.publishedTopics),
        subscribedTopics: connection.subscribedTopics && toMutable(connection.subscribedTopics),
      },
    };
  }
}

function toMutable(map: ReadonlyMap<string, ReadonlySet<string>>): Map<string, Set<string>> {
  return new Map([...map].map(([key, values]) => [key, new Set(values)]));
}
