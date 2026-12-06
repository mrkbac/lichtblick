/** @jest-environment jsdom */

// SPDX-License-Identifier: MPL-2.0

import { act, render, waitFor } from "@testing-library/react";
import type { Mock } from "vitest";

import { EmbedPage } from "./EmbedPage";

const HOST = "https://host.example";
const HOST_LAYOUT = {
  globalVariables: {},
  userNodes: {},
  playbackConfig: { speed: 1 },
  configById: { "RawMessages!host": {} },
  layout: "RawMessages!host",
};

/** A message from the host page; in jsdom the page is its own parent. */
function fromHost(data: unknown): void {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: HOST, source: window }));
  });
}

describe("EmbedPage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("opens the handshake's source with the handshake's layout", async () => {
    const posted = vi.spyOn(window, "postMessage").mockImplementation(() => {});
    render(<EmbedPage />);

    fromHost({ type: "origin-ack" });
    fromHost({
      type: "handshake-ack",
      payload: {
        initialLayoutParams: { storageKey: "main", opaqueLayout: HOST_LAYOUT },
        // Opening it fails (reported to the host), but it still starts a new workspace.
        initialDataSource: {
          type: "live",
          protocol: "foxglove-websocket",
          url: "ws://localhost:8765",
          transport: "parent",
        },
      },
    });

    await waitFor(() => {
      posted.mockClear();
      fromHost({ type: "get-layout" });
      expect(posted).toHaveBeenCalledWith(
        {
          type: "foxglove-layout-data",
          payload: expect.objectContaining({
            configById: { "RawMessages!host": expect.anything() },
          }),
        },
        HOST,
      );
    });

    // The test setup's ResizeObserver calls back synchronously, inside a render.
    const errors = (console.error as Mock).mock.calls.map((call) => String(call[0]));
    expect(errors.filter((message) => !message.includes("flushSync"))).toEqual([]);
    (console.error as Mock).mockClear();
  });

  it("swaps in a layout that keeps a tab and adds a panel, with every config and its speed", async () => {
    const posted = vi.spyOn(window, "postMessage").mockImplementation(() => {});
    render(<EmbedPage />);
    const tab = { activeTabIdx: 0, tabs: [{ title: "A", layout: "RawMessages!a" }] };
    const select = (layout: Record<string, unknown>) => {
      fromHost({
        type: "select-layout",
        payload: { storageKey: "main", force: true, opaqueLayout: { ...HOST_LAYOUT, ...layout } },
      });
    };
    fromHost({ type: "origin-ack" });
    fromHost({ type: "handshake-ack", payload: {} });
    select({ configById: { "Tab!t": tab, "RawMessages!a": {} }, layout: "Tab!t" });
    select({
      configById: { "Tab!t": tab, "RawMessages!a": {}, "Plot!b": { paths: [] } },
      layout: { direction: "row", first: "Tab!t", second: "Plot!b" },
      playbackConfig: { speed: 2 },
    });

    await waitFor(() => {
      posted.mockClear();
      fromHost({ type: "get-layout" });
      expect(posted).toHaveBeenCalledWith(
        {
          type: "foxglove-layout-data",
          payload: expect.objectContaining({
            configById: expect.objectContaining({ "Plot!b": { paths: [] } }),
            playbackConfig: { speed: 2 },
          }),
        },
        HOST,
      );
    });
    (console.error as Mock).mockClear();
  });
});
