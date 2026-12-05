// SPDX-License-Identifier: MPL-2.0

import {
  CLIP_FORMATS,
  clipSlots,
  defaultArrangement,
  fitRect,
  maxPanels,
  parseClipRequest,
} from "./clipLayout";

const LAYOUT = ["Image!a", "Gauge!b", "Plot!c", "Plot!d", "Plot!e"];

describe("parseClipRequest", () => {
  it("defaults to 16:9, side by side", () => {
    expect(parseClipRequest({ panel_ids: ["Image!a", "Gauge!b"] }, LAYOUT)).toEqual({
      format: "16:9",
      arrangement: "horizontal",
      panels: [{ panelId: "Image!a" }, { panelId: "Gauge!b" }],
    });
  });

  it("stacks portrait and square formats by default", () => {
    expect(parseClipRequest({ panel_ids: ["Image!a"], format: "9:16" }, LAYOUT).arrangement).toBe(
      "vertical",
    );
    expect(defaultArrangement("1:1")).toBe("vertical");
    expect(defaultArrangement("4:3")).toBe("horizontal");
  });

  it("takes a lone id, the old panel_id and 9x16", () => {
    expect(parseClipRequest({ panel_ids: "Image!a", format: "9x16" }, LAYOUT)).toMatchObject({
      format: "9:16",
      panels: [{ panelId: "Image!a" }],
    });
    expect(parseClipRequest({ panel_id: "Gauge!b" }, LAYOUT).panels).toEqual([
      { panelId: "Gauge!b" },
    ]);
  });

  it("names the allowed formats for an unknown one", () => {
    expect(() => parseClipRequest({ panel_ids: ["Image!a"], format: "21:9" }, LAYOUT)).toThrow(
      'Unknown format "21:9". Use one of: "16:9" (1280×720), "9:16" (720×1280), "1:1" (1080×1080), "4:3" (1024×768).',
    );
    expect(() => parseClipRequest({ panel_ids: ["Image!a"], format: "toString" }, LAYOUT)).toThrow(
      "Unknown format",
    );
    expect(() => parseClipRequest({ panel_ids: ["Image!a"], format: 16 }, LAYOUT)).toThrow(
      "Unknown format",
    );
  });

  it("names the allowed arrangements for an unknown one", () => {
    expect(() => parseClipRequest({ panel_ids: ["Image!a"], arrangement: "grid" }, LAYOUT)).toThrow(
      'Use "vertical" (top to bottom) or "horizontal" (side by side)',
    );
  });

  it("rejects panels that aren't in the layout, twice or missing", () => {
    expect(() => parseClipRequest({ panel_ids: ["Image!a", "Map!x"] }, LAYOUT)).toThrow(
      "No panel Map!x in the layout. get_layout lists the panel ids.",
    );
    expect(() => parseClipRequest({ panel_ids: ["Image!a", "Image!a"] }, LAYOUT)).toThrow(
      "lists a panel twice",
    );
    expect(() => parseClipRequest({ panel_ids: [] }, LAYOUT)).toThrow("List the clip's panels");
    expect(() => parseClipRequest({}, LAYOUT)).toThrow("List the clip's panels");
  });

  it("takes panels made just for the clip, mixed with layout panels in order", () => {
    expect(
      parseClipRequest(
        {
          panels: [
            { paths: ["/camera"], panel_type: "Image", title: " Front " },
            { panel_id: "Gauge!b" },
            { paths: "/speed" },
          ],
          format: "9:16",
        },
        LAYOUT,
      ).panels,
    ).toEqual([
      { paths: ["/camera"], panelType: "Image", title: "Front" },
      { panelId: "Gauge!b" },
      { paths: ["/speed"], panelType: undefined, title: undefined },
    ]);
  });

  it("says how to list panels for a bad one, or for both lists", () => {
    expect(() => parseClipRequest({ panels: [{ paths: [] }] }, LAYOUT)).toThrow(
      '{"paths":[]} is not a panel.',
    );
    expect(() => parseClipRequest({ panels: [{ panel_id: "Map!x" }] }, LAYOUT)).toThrow(
      "No panel Map!x in the layout",
    );
    expect(() =>
      parseClipRequest({ panels: [{ panel_id: "Image!a" }], panel_ids: ["Gauge!b"] }, LAYOUT),
    ).toThrow("Pass panels only.");
  });

  it("rejects more panels than the format fits, saying how many do", () => {
    expect(() =>
      parseClipRequest(
        { panel_ids: LAYOUT.slice(0, 3), format: "16:9", arrangement: "vertical" },
        LAYOUT,
      ),
    ).toThrow(
      "A 16:9 clip fits at most 2 panels stacked (4 horizontal). Pass fewer panels, another arrangement or another format.",
    );
    expect(() => parseClipRequest({ panel_ids: LAYOUT, format: "9:16" }, LAYOUT)).toThrow(
      "fits at most 4 panels stacked",
    );
  });
});

describe("maxPanels", () => {
  it("keeps every panel at least 320 px along the split", () => {
    expect(maxPanels("16:9", "horizontal")).toBe(4);
    expect(maxPanels("9:16", "vertical")).toBe(4);
    expect(maxPanels("1:1", "vertical")).toBe(3);
    expect(maxPanels("4:3", "vertical")).toBe(2);
  });
});

describe("clipSlots", () => {
  it("splits the frame evenly along the arrangement", () => {
    expect(clipSlots(2, "vertical")).toEqual([
      { x: 0, y: 0, width: 1, height: 0.5 },
      { x: 0, y: 0.5, width: 1, height: 0.5 },
    ]);
    expect(clipSlots(1, "horizontal")).toEqual([{ x: 0, y: 0, width: 1, height: 1 }]);
    expect(clipSlots(4, "horizontal")[3]).toEqual({ x: 0.75, y: 0, width: 0.25, height: 1 });
  });
});

describe("fitRect", () => {
  it("fits a portrait frame into a wide layout, centered", () => {
    expect(fitRect(CLIP_FORMATS["9:16"], { x: 100, y: 50, width: 1000, height: 800 })).toEqual({
      x: 375,
      y: 50,
      width: 450,
      height: 800,
    });
  });

  it("grows no larger than the cap", () => {
    expect(fitRect(CLIP_FORMATS["16:9"], { x: 0, y: 0, width: 4000, height: 4000 }, 1)).toEqual({
      x: 1360,
      y: 1640,
      width: 1280,
      height: 720,
    });
  });

  it("letterboxes a capture that is a pixel off", () => {
    expect(fitRect({ width: 721, height: 1280 }, { x: 0, y: 0, width: 720, height: 1280 })).toEqual(
      { x: 0, y: 1, width: 720, height: 1278 },
    );
  });
});
