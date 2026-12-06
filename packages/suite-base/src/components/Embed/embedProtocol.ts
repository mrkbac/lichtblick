// SPDX-License-Identifier: MPL-2.0

import { Time } from "@foxglove/rostime";

/**
 * The /embed page's side of the embed postMessage protocol. The host page drives it through the
 * published embed SDK (see embedProtocol.test.ts), so the message names and shapes are that SDK's.
 */

type PlaybackOptions = { autoplay?: boolean; startTime?: Time | number };

/** The sources this page opens; hosts may send other types, which it reports as unsupported. */
export type EmbedDataSource =
  | ({ type: "file"; file: File | File[] } & PlaybackOptions)
  | ({ type: "remote-file"; urls: string[] } & PlaybackOptions)
  | { type: "live"; protocol: string; url: string; transport?: string };

export type EmbedSidebars = { left?: "open" | "closed"; right?: "open" | "closed" };

export type EmbedLayoutParams = {
  storageKey: string;
  opaqueLayout?: unknown;
  /** A typed layout; not supported, only exported layout files (`opaqueLayout`). */
  layout?: unknown;
  force?: boolean;
};

export type EmbedCommand =
  | { type: "origin-ack" }
  | {
      type: "handshake-ack";
      payload: {
        initialDataSource?: EmbedDataSource;
        initialLayoutParams?: EmbedLayoutParams;
        initialSidebars?: EmbedSidebars;
      };
    }
  | { type: "set-data-source"; payload: EmbedDataSource }
  | { type: "select-layout"; payload: EmbedLayoutParams }
  | { type: "set-layout"; payload: unknown }
  | { type: "get-layout" }
  | { type: "set-keybinding-config" }
  | { type: "seek-playback"; payload: Time }
  | { type: "start-playback" }
  | { type: "pause-playback" }
  | { type: "play-until"; payload: { time: Time } };

export type EmbedHandlers = {
  setDataSource: (source: EmbedDataSource) => void;
  /** `origin` is the host page's, so hosts never share stored layouts. */
  selectLayout: (params: EmbedLayoutParams, origin: string) => void;
  setSidebars: (sidebars: EmbedSidebars) => void;
  getLayout: () => unknown;
  seek: (time: Time) => void;
  play: () => void;
  pause: () => void;
  playUntil: (time: Time) => void;
};

/** What the host's SDK may use: only features this page has. */
const CAPABILITIES = ["initial-sidebars"];

/**
 * Talks to the host page: asks for its origin, then for the initial state, then answers commands.
 * Messages from anything but the parent window, or (after the first answer) another origin, are
 * ignored, and replies go only to that origin.
 */
export class EmbedChannel {
  #parent: Window;
  #handlers: EmbedHandlers;
  #origin?: string;

  public constructor(parent: Window, handlers: EmbedHandlers) {
    this.#parent = parent;
    this.#handlers = handlers;
  }

  public start(): void {
    // The origin is unknown until the host answers; this message carries nothing.
    this.#parent.postMessage({ type: "foxglove-origin-request" }, "*");
  }

  public error(message: string): void {
    this.#post({ type: "foxglove-error", payload: message });
  }

  public handle = (event: MessageEvent<EmbedCommand>): void => {
    if (event.source !== this.#parent) {
      return;
    }
    const command = event.data;
    if (this.#origin == undefined) {
      if (command.type === "origin-ack") {
        this.#origin = event.origin;
        this.#post({ type: "foxglove-handshake-request", capabilities: CAPABILITIES });
      }
      return;
    }
    if (event.origin !== this.#origin) {
      return;
    }
    const handlers = this.#handlers;
    switch (command.type) {
      case "handshake-ack": {
        const { initialDataSource, initialLayoutParams, initialSidebars } = command.payload;
        if (initialSidebars) {
          handlers.setSidebars(initialSidebars);
        }
        if (initialLayoutParams) {
          handlers.selectLayout(initialLayoutParams, this.#origin);
        }
        if (initialDataSource) {
          handlers.setDataSource(initialDataSource);
        }
        this.#post({ type: "foxglove-handshake-complete" });
        break;
      }
      case "set-data-source":
        handlers.setDataSource(command.payload);
        break;
      case "select-layout":
        handlers.selectLayout(command.payload, this.#origin);
        break;
      case "get-layout":
        this.#post({ type: "foxglove-layout-data", payload: handlers.getLayout() });
        break;
      case "seek-playback":
        handlers.seek(command.payload);
        break;
      case "start-playback":
        handlers.play();
        break;
      case "pause-playback":
        handlers.pause();
        break;
      case "play-until":
        handlers.playUntil(command.payload.time);
        break;
      // Older SDKs' setLayoutData: the layout replaces whatever is open.
      case "set-layout":
        handlers.selectLayout(
          { storageKey: "default", opaqueLayout: command.payload, force: true },
          this.#origin,
        );
        break;
      case "set-keybinding-config":
        this.error("Keybinding overrides are not supported");
        break;
      // ponytail: other (experimental) commands are ignored; add them when a host needs one.
    }
  };

  #post(message: { type: string; payload?: unknown; capabilities?: string[] }): void {
    if (this.#origin != undefined) {
      this.#parent.postMessage(message, this.#origin);
    }
  }
}
