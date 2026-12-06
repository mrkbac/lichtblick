/** @jest-environment jsdom */

// SPDX-License-Identifier: MPL-2.0

import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Mock } from "vitest";
import "@testing-library/jest-dom/vitest";

import type { EmbeddedWorkspaceProps } from "@digitalis/suite-base/components/Embed/EmbeddedWorkspace";
import {
  DEMO_STEP_MS,
  PanelDocs,
  schemaDisplayNames,
} from "@digitalis/suite-base/components/PanelDocs/PanelDocs";
import {
  PanelGuide,
  usePanelGuideStore,
} from "@digitalis/suite-base/components/PanelDocs/PanelGuide";
import PanelCatalogContext, { PanelInfo } from "@digitalis/suite-base/context/PanelCatalogContext";
import ThemeProvider from "@digitalis/suite-base/theme/ThemeProvider";

// The demo's workspace, reduced to the panel configs it would start with.
vi.mock("@digitalis/suite-base/components/Embed/EmbeddedWorkspace", () => ({
  default: (props: EmbeddedWorkspaceProps) => (
    <pre data-testid="demo-config">{JSON.stringify(props.layout.configById)}</pre>
  ),
}));

function panel(type: string, docs: PanelDocs, extra: Partial<PanelInfo> = {}): PanelInfo {
  return {
    title: type,
    type,
    module: vi.fn(),
    docs: async () => ({ default: docs }),
    ...extra,
  };
}

const PANELS: PanelInfo[] = [
  panel("Grid", {
    intro: "Shows cameras.",
    schemas: ["sensor_msgs/Image", "sensor_msgs/msg/Image"],
  }),
  panel(
    "Scene",
    {
      intro: "Shows everything.",
      schemas: ["sensor_msgs/PointCloud2"],
      buttons: [
        { id: "logCopy", icon: () => <svg data-testid="copy-icon" />, placement: "toolbar" },
      ],
      settings: () => ({
        general: {
          label: "View",
          actions: [
            { type: "action", id: "reset", label: "Reset view", tooltip: "Restores the defaults." },
            { type: "action", id: "silent", label: "Undocumented" },
          ],
          fields: { size: { input: "number", label: "Size", help: "Point size in pixels." } },
        },
      }),
      tasks: [{ title: "Zoom in", steps: ["Open **View**.", "Set `size` to 2."] }],
      sections: [{ title: "Data", items: [["Paths", "Any numeric field."]] }],
    },
    {
      shortcuts: [
        {
          id: "s.reset",
          titleKey: "resetView",
          keys: [{ key: "r" }],
          mouse: [{ action: "drag", button: "right" }],
        },
      ],
    },
  ),
  { title: "Extension", type: "Extension", module: vi.fn() },
];

function renderGuide(panels = PANELS) {
  const catalog = {
    getPanels: () => panels,
    getPanelByType: (type: string) => panels.find((info) => info.type === type),
  };
  render(
    <ThemeProvider isDark={false}>
      <PanelCatalogContext.Provider value={catalog}>
        <PanelGuide />
      </PanelCatalogContext.Provider>
    </ThemeProvider>,
  );
}

describe("schemaDisplayNames", () => {
  it("merges encoding variants of one schema", () => {
    expect(
      schemaDisplayNames([
        "sensor_msgs/NavSatFix",
        "sensor_msgs/msg/NavSatFix",
        "ros.sensor_msgs.NavSatFix",
        "foxglove_msgs/LocationFix",
        "foxglove::LocationFix",
        "foxglove.LocationFix",
      ]),
    ).toEqual(["foxglove.LocationFix", "sensor_msgs/NavSatFix"]);
  });
});

describe("PanelGuide", () => {
  beforeEach(() => {
    // jsdom has no layout
    Element.prototype.scrollIntoView = vi.fn();
    usePanelGuideStore.setState({ open: false, panelType: undefined });
  });

  it("renders nothing while closed", () => {
    renderGuide();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens at the requested panel with its generated buttons, settings, and input", async () => {
    renderGuide();
    act(() => {
      usePanelGuideStore.getState().show("Scene");
    });

    expect(await screen.findByText("Shows everything.")).toBeInTheDocument();
    expect(screen.getByText("sensor_msgs/PointCloud2")).toBeInTheDocument();
    // Buttons: icon from the declaration, title and help from panelButtons.
    expect(screen.getByTestId("copy-icon")).toBeInTheDocument();
    expect(screen.getByText("Copies all messages that pass the filters.")).toBeInTheDocument();
    // Settings: from the builder, under the node's label.
    expect(screen.getByRole("heading", { name: "View" })).toBeInTheDocument();
    expect(screen.getByText("Point size in pixels.")).toBeInTheDocument();
    expect(screen.getByText("Restores the defaults.")).toBeInTheDocument();
    expect(screen.queryByText("Undocumented")).not.toBeInTheDocument();
    expect(screen.getByText("Any numeric field.")).toBeInTheDocument();
    // Keyboard and mouse: keys and gestures of one declaration.
    expect(screen.getByText("R")).toBeInTheDocument();
    expect(screen.getByText("Right-drag")).toBeInTheDocument();
    // Tasks: numbered steps, UI labels bold, paths as code.
    expect(screen.getByText("Zoom in")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Open View.",
      "Set size to 2.",
    ]);
    expect(screen.getByText("View", { selector: "strong" })).toBeInTheDocument();
    expect(screen.getByText("size", { selector: "code" })).toBeInTheDocument();
    // Tasks and hand-written facts first, then the generated sections, schemas last.
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent),
    ).toEqual(["How to", "Data", "Buttons", "Settings", "Keyboard and mouse", "Supported schemas"]);
    // Panels without docs aren't listed.
    expect(screen.queryByRole("button", { name: "Extension" })).not.toBeInTheDocument();
  });

  it("finds panels by schema and switches between them", async () => {
    renderGuide();
    act(() => {
      usePanelGuideStore.getState().show("Scene");
    });
    await screen.findByText("Shows everything.");

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "image" } });
    expect(screen.queryByRole("button", { name: "Scene" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Grid" }));
    expect(screen.getByText("Shows cameras.")).toBeInTheDocument();
    expect(screen.getByText("sensor_msgs/Image")).toBeInTheDocument();
  });

  it("skips a panel whose docs fail to load and still shows the others", async () => {
    const broken: PanelInfo = {
      title: "Broken",
      type: "Broken",
      module: vi.fn(),
      docs: async () => await Promise.reject(new Error("chunk failed")),
    };
    renderGuide([...PANELS, broken]);
    act(() => {
      usePanelGuideStore.getState().show("Scene");
    });

    expect(await screen.findByText("Shows everything.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Broken" })).not.toBeInTheDocument();
    expect(console.error).toHaveBeenCalled();
    (console.error as Mock).mockClear();
  });

  it("shows a live demo that each task with a demo config can switch", async () => {
    const demoPanel = panel("Chart", {
      intro: "Draws lines.",
      demo: async () => ({
        default: { caption: "Sample data.", data: {}, config: { mode: "time", width: 1 } },
      }),
      tasks: [
        { title: "Read the docs", steps: ["Scroll."] },
        { title: "See frequencies", steps: ["Set **Display**."], demo: { mode: "fft" } },
      ],
    });
    renderGuide([{ ...demoPanel, module: async () => ({ default: (() => <div />) as never }) }]);
    act(() => {
      usePanelGuideStore.getState().show("Chart");
    });

    const demoConfig = async () =>
      JSON.parse((await screen.findByTestId("demo-config")).textContent);
    expect(await demoConfig()).toEqual({ "Chart!demo": { mode: "time", width: 1 } });
    expect(screen.getByText("Sample data.")).toBeInTheDocument();
    // Only the task with a demo config offers one.
    expect(screen.getAllByRole("button", { name: "Show me" })).toHaveLength(1);

    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByRole("button", { name: "Show me" }));
    expect(await demoConfig()).toEqual({ "Chart!demo": { mode: "fft", width: 1 } });
    // Walks the steps, then stays on the result.
    expect(screen.getByText("See frequencies: step 1 of 1")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(DEMO_STEP_MS);
    });
    expect(screen.getByText("Showing: See frequencies")).toBeInTheDocument();
    vi.useRealTimers();

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(await demoConfig()).toEqual({ "Chart!demo": { mode: "time", width: 1 } });
  });
});
