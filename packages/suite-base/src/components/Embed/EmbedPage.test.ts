/** @jest-environment jsdom */

// SPDX-License-Identifier: MPL-2.0

import { pickLayout } from "./EmbedPage";

const HOST = "https://host.example";
const FILE = { globalVariables: {}, userNodes: {}, playbackConfig: { speed: 1 } };
// An exported layout file with the split tree that older files use.
const SPLIT = {
  ...FILE,
  configById: { "RawMessages!a": {}, "Plot!b": {} },
  layout: { first: "RawMessages!a", second: "Plot!b", direction: "row" },
};

describe("pickLayout", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("converts an exported layout the way the app imports one", () => {
    const { layout } = pickLayout({ storageKey: "main", opaqueLayout: SPLIT }, HOST);
    expect(layout.layout).not.toHaveProperty("first");
    expect(Object.keys(layout.configById)).toEqual(["RawMessages!a", "Plot!b"]);
  });

  it("opens the stored layout unless the host forces its own", () => {
    const stored = { ...FILE, configById: { "Map!c": {} }, layout: { panels: ["Map!c"] } };
    localStorage.setItem(
      `embed.layout:${JSON.stringify([HOST, "main"])}`,
      JSON.stringify(stored) ?? "",
    );

    expect(pickLayout({ storageKey: "main", opaqueLayout: SPLIT }, HOST).layout.configById).toEqual(
      stored.configById,
    );
    expect(
      pickLayout({ storageKey: "main", opaqueLayout: SPLIT, force: true }, HOST).layout.configById,
    ).toEqual(SPLIT.configById);
    // Another site's embed doesn't see it.
    expect(
      pickLayout({ storageKey: "main", opaqueLayout: SPLIT }, "https://other.example").layout
        .configById,
    ).toEqual(SPLIT.configById);
  });

  it("rejects what isn't a layout file", () => {
    expect(() => pickLayout({ storageKey: "main", opaqueLayout: { layout: 5 } }, HOST)).toThrow();
    expect(() =>
      pickLayout({ storageKey: "main", layout: { version: 1, content: {} } }, HOST),
    ).toThrow("Typed layouts are not supported");
  });
});
