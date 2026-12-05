/** @vitest-environment jsdom */
// SPDX-License-Identifier: MPL-2.0

import { SettingsTree } from "@lichtblick/suite";
import { MessagePipelineContext } from "@lichtblick/suite-base/components/MessagePipeline";
import { CurrentLayoutActions } from "@lichtblick/suite-base/context/CurrentLayoutContext";
import { LayoutData } from "@lichtblick/suite-base/context/CurrentLayoutContext/actions";
import { PanelCatalog } from "@lichtblick/suite-base/context/PanelCatalogContext";
import { PANEL_TITLE_CONFIG_KEY } from "@lichtblick/suite-base/util/layout";

import { useClipPanels } from "./ClipPanels";
import { recordClip } from "./capturePanel";
import { createHealthTool } from "./healthTool";
import { createLayoutTools } from "./layoutTools";
import { createTfTools } from "./tfTool";
import { createAgentTools } from "./tools";
import { createWatchTools } from "./watchTools";

vi.mock("./capturePanel", () => ({ capturePanel: vi.fn(), recordClip: vi.fn() }));

const data: LayoutData = {
  configById: { "Plot!a": { title: "Speed" }, "3D!b": {} },
  layout: { direction: "row", children: [{ panels: ["Plot!a"] }, { panels: ["3D!b"] }] },
  globalVariables: {},
  playbackConfig: { speed: 1 },
};

const settingsTree: SettingsTree = {
  actionHandler: () => undefined,
  nodes: {
    general: {
      label: "General",
      fields: {
        showLegend: { label: "Show legend", input: "boolean", value: true, help: "Legend" },
      },
      children: { axis: { label: "Axis", visible: false } },
    },
  },
};

function setup(layout: LayoutData = data) {
  const showSetting = vi.fn();
  const actions = {
    getCurrentLayoutState: () => ({ selectedLayout: { id: "l", data: layout } }),
    savePanelConfigs: vi.fn(),
    changePanelLayout: vi.fn(),
    closePanel: vi.fn(),
    addPanel: vi.fn(),
  } as unknown as CurrentLayoutActions;
  const panelCatalog: PanelCatalog = {
    getPanels: () => [],
    getPanelByType: (type) => ({
      type,
      title: type,
      module: vi.fn(),
      openIn:
        type === "Gauge"
          ? undefined
          : type === "Plot" || type === "Indicator"
            ? { kind: "field" as const, multiple: type === "Plot" }
            : { kind: "path" as const },
    }),
  };
  const tools = createLayoutTools({
    actions,
    panelCatalog,
    getPipeline: () =>
      ({ sortedTopics: [{ name: "/a", schemaName: "S" }] }) as unknown as MessagePipelineContext,
    subscribePipeline: () => () => undefined,
    getScriptDiagnostics: () => undefined,
    vision: false,
    getSettingsTree: (id) => (id === "Plot!a" ? settingsTree : undefined),
    showSetting,
  });
  const run = async (name: string, input: Record<string, unknown>) =>
    await tools.find((tool) => tool.name === name)!.run(input, new AbortController().signal);
  return { actions, run, showSetting, tools };
}

describe("layout tools", () => {
  it("describes every parameter, so small models know what to pass", () => {
    const getPipeline = () => ({}) as MessagePipelineContext;
    const tools = [
      ...setup().tools,
      ...createAgentTools(getPipeline),
      createHealthTool(getPipeline),
      ...createTfTools(getPipeline, {} as CurrentLayoutActions),
      ...createWatchTools(getPipeline, () => false),
    ];
    const undescribed = tools.flatMap((tool) =>
      Object.entries(tool.inputSchema.properties)
        .filter(([, schema]) => (schema as { description?: string }).description == undefined)
        .map(([name]) => `${tool.name}.${name}`),
    );
    expect(undescribed).toEqual([]);
  });

  it("offers look_at_panel to every model, and says so when it can't see", async () => {
    const { tools, run } = setup();
    expect(tools.map((tool) => tool.name)).toContain("look_at_panel");
    await expect(run("look_at_panel", { panel_id: "Plot!a" })).resolves.toMatch(
      "This model can't see images",
    );
  });

  it("asks before every change, never before reading", () => {
    const { tools } = setup();
    const writes = tools.filter((tool) => tool.confirm).map((tool) => tool.name);
    expect(writes).not.toContain("get_layout");
    expect(writes).toContain("close_panel");
    expect(tools.find((t) => t.name === "close_panel")!.confirm!({ panel_id: "Plot!a" })).toEqual({
      summary: "Close Plot",
    });
  });

  it("rearranges only the panels that are there", async () => {
    const { actions, run } = setup();
    await expect(
      run("arrange_layout", { layout: { panels: ["Plot!a", "Plot!zzz"] } }),
    ).rejects.toThrow("exactly these panels");
    await run("arrange_layout", {
      layout: { direction: "column", children: [{ panels: ["3D!b"] }, { panels: ["Plot!a"] }] },
    });
    expect(actions.changePanelLayout).toHaveBeenCalledTimes(1);
  });

  it("never puts a panel in two places, and says how to make tabs instead", async () => {
    const { actions, run } = setup();
    const tabs = (ids: string[]) => ({
      activeTabIdx: 0,
      tabs: [{ title: "Overview", layout: { panels: ids } }],
    });
    // Copying open panels into a new Tab panel: the step that broke the layout.
    await expect(run("add_panel", { panel_type: "Tab", config: tabs(["Plot!a"]) })).rejects.toThrow(
      /Plot!a would be in two[\s\S]*move_panel/,
    );
    expect(actions.addPanel).not.toHaveBeenCalled();
    await run("add_panel", { panel_type: "Tab", config: tabs([]) });
    expect(actions.addPanel).toHaveBeenCalledTimes(1);
  });

  it("puts panels into a tab of a Tab panel, or a new tab one past the last", async () => {
    const { actions, run } = setup({
      ...data,
      configById: { ...data.configById, "Tab!t": { activeTabIdx: 0, tabs: [{ title: "A" }] } },
      layout: {
        direction: "row",
        children: [{ panels: ["Plot!a", "3D!b"] }, { panels: ["Tab!t"] }],
      },
    });
    await run("move_panel", { panel_id: "Plot!a", tab_id: "Tab!t", tab_index: 1 });
    expect(actions.addPanel).toHaveBeenCalledWith(
      expect.objectContaining({ id: "Plot!a", tabId: "Tab!t", tabIndex: 1 }),
    );
    await expect(
      run("move_panel", { panel_id: "Plot!a", tab_id: "Tab!t", tab_index: 2 }),
    ).rejects.toThrow("must be 0 to 1");
    await expect(run("move_panel", { panel_id: "Plot!a", tab_id: "3D!b" })).rejects.toThrow(
      "not a Tab or Stack panel",
    );
    await expect(run("move_panel", { panel_id: "Tab!t", tab_id: "Tab!t" })).rejects.toThrow(
      "into itself",
    );
    await expect(run("move_panel", { panel_id: "Plot!a", tab_index: 0 })).rejects.toThrow(
      "tab_index needs tab_id",
    );
  });

  it("won't move a Tab or Stack panel into its own tabs", async () => {
    const { actions, run } = setup({
      ...data,
      configById: {
        ...data.configById,
        "Tab!t": { activeTabIdx: 0, tabs: [{ title: "A", layout: { panels: ["Stack!s"] } }] },
        "Stack!s": { tabs: [{ title: "", layout: { panels: ["Map!m"] } }] },
      },
      layout: { direction: "row", children: [{ panels: ["Plot!a"] }, { panels: ["Tab!t"] }] },
    });
    await expect(run("move_panel", { panel_id: "Tab!t", next_to: "Map!m" })).rejects.toThrow(
      "inside Tab!t",
    );
    await expect(run("move_panel", { panel_id: "Tab!t", tab_id: "Stack!s" })).rejects.toThrow(
      "inside Tab!t",
    );
    expect(actions.addPanel).not.toHaveBeenCalled();
  });

  it("takes a panel id without its type, when only one panel has that suffix", async () => {
    const { actions, run, tools } = setup({
      ...data,
      configById: { ...data.configById, "Map!b": {} },
      layout: {
        direction: "row",
        children: [{ panels: ["Plot!a", "3D!b"] }, { panels: ["Map!b"] }],
      },
    });
    await run("close_panel", { panel_id: "a" });
    expect(actions.closePanel).toHaveBeenCalledWith({ id: "Plot!a" });
    expect(tools.find((t) => t.name === "close_panel")!.confirm!({ panel_id: "a" })).toEqual({
      summary: "Close Plot",
    });
    await expect(run("close_panel", { panel_id: "b" })).rejects.toThrow("No panel b");
  });

  it("opens a new panel inside a Tab panel passed as panel_id", async () => {
    const { actions, run } = setup({
      ...data,
      configById: { ...data.configById, "Tab!t": { activeTabIdx: 0, tabs: [{ title: "A" }] } },
      layout: { direction: "row", children: [{ panels: ["Plot!a"] }, { panels: ["Tab!t"] }] },
    });
    await run("open_in_panel", {
      paths: ["/a.x"],
      panel_type: "Plot",
      panel_id: "t",
      tab_index: 0,
    });
    expect(actions.addPanel).toHaveBeenCalledWith(
      expect.objectContaining({ tabId: "Tab!t", tabIndex: 0 }),
    );
  });

  it("answers a field written with a slash with the path written with a dot", async () => {
    const { actions, run } = setup();
    await expect(run("open_in_panel", { paths: ["/a/x/y"] })).rejects.toThrow(
      "not a slash: /a.x.y",
    );
    await expect(run("open_in_panel", { paths: ["/b/x"] })).rejects.toThrow(
      "not a message path on a topic",
    );
    expect(actions.addPanel).not.toHaveBeenCalled();
  });

  it("reshapes tabs only into valid trees of the panels they hold now", async () => {
    const { actions, run } = setup({
      ...data,
      configById: {
        ...data.configById,
        "Tab!t": {
          activeTabIdx: 0,
          tabs: [{ title: "A", layout: { panels: ["Map!m", "Map!n"] } }],
        },
      },
      layout: { direction: "row", children: [{ panels: ["Plot!a"] }, { panels: ["Tab!t"] }] },
    });
    const tabs = [
      { title: "A", layout: { direction: "row", children: [{ panels: ["Map!m"] }] } },
      { title: "B", layout: { panels: ["Map!n"] } },
      { title: "C" },
    ];
    await run("update_panel_config", { panel_id: "Tab!t", config: { tabs } });
    expect(actions.savePanelConfigs).toHaveBeenCalledWith({
      configs: [{ id: "Tab!t", config: { tabs } }],
    });
    // The old string form would be dropped, and the Tab panel's panels with it.
    await expect(
      run("update_panel_config", {
        panel_id: "Tab!t",
        config: { tabs: [{ title: "A", layout: { first: "Map!m", second: "Map!n" } }] },
      }),
    ).rejects.toThrow("not a valid tree");
    await expect(
      run("update_panel_config", {
        panel_id: "Tab!t",
        config: { tabs: [{ title: "A", layout: { panels: ["Map!m", "Map!o"] } }] },
      }),
    ).rejects.toThrow("exactly these panels: Map!m, Map!n");
    // get_layout cuts long lists; sending one back would lose what was cut.
    await expect(
      run("update_panel_config", {
        panel_id: "Tab!t",
        config: {
          tabs: [{ title: "A", layout: { panels: ["Map!m", "Map!n", "…(2 more, 12 total)"] } }],
        },
      }),
    ).rejects.toThrow("cut");
    expect(actions.savePanelConfigs).toHaveBeenCalledTimes(1);
    await expect(
      run("update_panel_config", { panel_id: "Tab!t", config: { title: "abc…(523 chars)" } }),
    ).rejects.toThrow("cut");
    // A title that only looks like a cut is the user's own.
    await run("update_panel_config", { panel_id: "Tab!t", config: { title: "…" } });
    expect(actions.savePanelConfigs).toHaveBeenCalledTimes(2);
  });

  it("still changes a layout that already holds a panel twice", async () => {
    const { actions, run } = setup({
      ...data,
      layout: { direction: "row", children: [{ panels: ["Plot!a"] }, { panels: ["Plot!a"] }] },
    });
    await run("update_panel_config", { panel_id: "Plot!a", config: { title: "Speed" } });
    expect(actions.savePanelConfigs).toHaveBeenCalledTimes(1);
  });

  it("refuses paths a panel type can't show, saying what it takes", async () => {
    const { actions, run } = setup();
    await expect(run("open_in_panel", { paths: ["/a"], panel_type: "Indicator" })).rejects.toThrow(
      "shows a field, not a whole message: name one, e.g. /a.value",
    );
    expect(actions.addPanel).not.toHaveBeenCalled();
  });

  it("names the panels it opens", async () => {
    const { actions, run } = setup();
    await run("open_in_panel", { paths: ["/a.x"], panel_type: "Plot", title: " Speed " });
    await run("add_panel", { panel_type: "SourceInfo", title: "Source" });
    await run("add_panel", { panel_type: "SourceInfo" });
    const configs = vi.mocked(actions.addPanel).mock.calls.map(([payload]) => payload.config);
    expect(configs).toEqual([
      { [PANEL_TITLE_CONFIG_KEY]: "Speed" },
      { [PANEL_TITLE_CONFIG_KEY]: "Source" },
      undefined,
    ]);
  });

  it("changes and closes only existing panels", async () => {
    const { actions, run } = setup();
    await expect(run("close_panel", { panel_id: "Map!x" })).rejects.toThrow("No panel Map!x");
    await run("update_panel_config", { panel_id: "Plot!a", config: { title: "Velocity" } });
    expect(actions.savePanelConfigs).toHaveBeenCalledWith({
      configs: [{ id: "Plot!a", config: { title: "Velocity" } }],
    });
  });

  it("lists a panel's settings rows and points only at rows that exist", async () => {
    const { run, showSetting } = setup();
    expect(await run("get_panel_settings", { panel_id: "Plot!a" })).toBe(
      [
        "Settings of Plot (Plot!a):",
        '["general"] General',
        '["general","showLegend"] General › Show legend = true (true or false): Legend',
        '["general","axis"] General › Axis (hidden)',
        '["general","axis","visible"] shown = false (true or false)',
      ].join("\n"),
    );
    await expect(
      run("show_setting", { panel_id: "Plot!a", path: ["general", "nope"] }),
    ).rejects.toThrow("get_panel_settings lists its rows");
    await expect(run("show_setting", { panel_id: "3D!b", path: ["general"] })).rejects.toThrow(
      "has no setting",
    );
    await run("show_setting", { panel_id: "Plot!a", path: ["general", "showLegend"] });
    await run("show_setting", { panel_id: "Plot!a", path: ["general", "axis"] });
    expect(showSetting.mock.calls).toEqual([
      ["Plot!a", ["general", "showLegend"]],
      ["Plot!a", ["general", "axis"]],
    ]);
  });
});

/**
 * A stand-in 3D-like panel: its settings tree is drawn from its config, its handler changes the
 * config, and it reads only grid layers in its own format, like a real panel ignoring the rest.
 */
function fakePanel() {
  type Layer = { layerId: string; size: number; position: [number, number, number] };
  const layout: LayoutData = {
    configById: { "3D!c": { distance: 20, layers: {} } },
    layout: { panels: ["3D!c"] },
    globalVariables: {},
    playbackConfig: { speed: 1 },
  };
  const config = () =>
    layout.configById["3D!c"]! as { distance: number; layers: Record<string, Layer> };
  const save = (change: Record<string, unknown>) => {
    layout.configById["3D!c"] = { ...config(), ...change };
    tree = draw();
  };
  const draw = (): SettingsTree => ({
    actionHandler: (action) => {
      if (action.action === "perform-node-action" && action.payload.id === "add-grid") {
        save({
          layers: { ...config().layers, g1: { layerId: "grid", size: 10, position: [0, 0, 0] } },
        });
      } else if (action.action === "update") {
        const [, key, field] = action.payload.path;
        if (key === "distance") {
          save({ distance: action.payload.value });
        } else if (key != undefined && field != undefined) {
          const layer = config().layers[key]!;
          save({
            layers: { ...config().layers, [key]: { ...layer, [field]: action.payload.value } },
          });
        }
      }
    },
    nodes: {
      view: {
        label: "View",
        fields: {
          distance: { label: "Distance", input: "number", min: 0, value: config().distance },
        },
      },
      layers: {
        label: "Custom layers",
        actions: [{ type: "action", id: "add-grid", label: "Add grid" }],
        children: Object.fromEntries(
          Object.entries(config().layers)
            .filter(([, layer]) => layer.layerId === "grid")
            .map(([key, layer]) => [
              key,
              {
                label: "Grid",
                fields: {
                  size: { label: "Size", input: "number" as const, min: 0, value: layer.size },
                  position: { label: "Position", input: "vec3" as const, value: layer.position },
                },
              },
            ]),
        ),
      },
    },
  });
  let tree = draw();
  const actions = {
    getCurrentLayoutState: () => ({ selectedLayout: { id: "l", data: layout } }),
    savePanelConfigs: vi.fn(({ configs }: { configs: { config: Record<string, unknown> }[] }) => {
      save(configs[0]!.config);
    }),
  } as unknown as CurrentLayoutActions;
  const tools = createLayoutTools({
    actions,
    panelCatalog: {
      getPanels: () => [],
      getPanelByType: (type) => ({
        type,
        title: type,
        module: async () => ({ default: { defaultConfig: { distance: 20, layers: {} } } }) as never,
      }),
    },
    getPipeline: () => ({ sortedTopics: [] }) as unknown as MessagePipelineContext,
    subscribePipeline: () => () => undefined,
    getScriptDiagnostics: () => undefined,
    vision: false,
    getSettingsTree: () => tree,
    showSetting: vi.fn(),
  });
  const run = async (name: string, input: Record<string, unknown>) =>
    await tools.find((tool) => tool.name === name)!.run(input, new AbortController().signal);
  return { run, config, actions };
}

describe("changing panels through their settings", () => {
  it("lists value kinds and buttons, presses buttons and sets checked values", async () => {
    const { run, config } = fakePanel();
    const rows = (await run("get_panel_settings", { panel_id: "3D!c" })) as string;
    expect(rows).toContain('["view","distance"] View › Distance = 20 (number 0 to …)');
    expect(rows).toContain('["layers"] buttons: "add-grid" (Add grid)');

    const added = await run("run_setting_action", {
      panel_id: "3D!c",
      path: ["layers"],
      action: "Add grid",
    });
    expect(added).toContain('["layers","g1","position"]');

    await run("change_settings", {
      panel_id: "3D!c",
      changes: [
        { path: ["layers", "g1", "position"], value: [1, 2, 0] },
        // As text, the way the schema asks for it
        { path: ["layers", "g1", "size"], value: "4" },
      ],
    });
    // Both changes land: each goes through the tree drawn after the one before.
    expect(config().layers.g1).toMatchObject({ size: 4, position: [1, 2, 0] });
  });

  it("refuses values a row doesn't take, and changes nothing then", async () => {
    const { run, config } = fakePanel();
    await expect(
      run("change_settings", {
        panel_id: "3D!c",
        changes: [
          { path: ["view", "distance"], value: 5 },
          { path: ["view", "distance"], value: -1 },
        ],
      }),
    ).rejects.toThrow('["view","distance"] takes number 0 to …, not -1');
    await expect(
      run("change_settings", { panel_id: "3D!c", changes: [{ path: ["view"], value: 1 }] }),
    ).rejects.toThrow("that's a group");
    await expect(
      run("run_setting_action", { panel_id: "3D!c", path: ["layers"], action: "add-plane" }),
    ).rejects.toThrow('its buttons: "add-grid" (Add grid)');
    expect(config().distance).toBe(20);
  });

  it("refuses raw config of another kind, and undoes keys the panel doesn't read", async () => {
    const { run, config } = fakePanel();
    await expect(
      run("update_panel_config", { panel_id: "3D!c", config: { distance: "far" } }),
    ).rejects.toThrow('distance is a number like 20, not "far"');

    await expect(
      run("update_panel_config", {
        panel_id: "3D!c",
        config: { planes: { plane: { type: "grid", size: [10, 10] } } },
      }),
    ).rejects.toThrow("Undone");
    expect(config()).toMatchObject({ planes: undefined });

    // Entries of a known key stay even when the panel doesn't draw them (yet), like a topic
    // whose messages haven't loaded.
    await run("update_panel_config", {
      panel_id: "3D!c",
      config: { layers: { later: { layerId: "unloaded", size: 3, position: [0, 0, 0] } } },
    });
    expect(Object.keys(config().layers)).toEqual(["later"]);
  });

  it("tells how to change a panel in its guide, with its raw config keys", async () => {
    const { run } = fakePanel();
    const docs = (await run("get_panel_docs", { panel_type: "3D" })) as string;
    expect(docs).toContain("In this layout: 3D!c.");
    expect(docs).toContain("distance: number, layers: object");
  });
});

describe("record_clip", () => {
  it("records panels made just for the clip outside the layout and reports what each got", async () => {
    const layout: LayoutData = {
      ...data,
      configById: { "Plot!a": { paths: [{ value: "/odom.speed" }] } },
      layout: { panels: ["Plot!a"] },
    };
    const actions = {
      getCurrentLayoutState: () => ({ selectedLayout: { id: "l", data: layout } }),
      savePanelConfigs: vi.fn(),
      addPanel: vi.fn(),
    } as unknown as CurrentLayoutActions;
    const setSubscriptions = vi.fn();
    let emit: ((state: MessagePipelineContext) => void) | undefined;
    const tools = createLayoutTools({
      actions,
      panelCatalog: {
        getPanels: () => [],
        getPanelByType: (type) => ({ type, title: type, module: vi.fn() }),
      },
      getPipeline: () =>
        ({
          sortedTopics: [
            { name: "/odom", schemaName: "Odom" },
            { name: "/camera", schemaName: "Image" },
          ],
          playerState: { activeData: { isPlaying: false } },
          startPlayback: vi.fn(),
          pausePlayback: vi.fn(),
          setSubscriptions,
        }) as unknown as MessagePipelineContext,
      subscribePipeline: (fn) => {
        emit = fn;
        return () => {
          emit = undefined;
        };
      },
      getScriptDiagnostics: () => undefined,
      vision: false,
      getSettingsTree: () => undefined,
      showSetting: vi.fn(),
    });
    // What ClipPanels draws: the clip's own panels in the page.
    const drawn: HTMLElement[] = [];
    const unsubscribe = useClipPanels.subscribe(({ layout: clipLayout }) => {
      for (const id of Object.keys(clipLayout?.configById ?? {})) {
        const element = document.createElement("div");
        element.dataset.panelId = id;
        document.body.append(element);
        drawn.push(element);
      }
    });
    let clipConfigs: Record<string, unknown> | undefined;
    vi.mocked(recordClip).mockImplementation(async (_stage, { onStart }) => {
      clipConfigs = useClipPanels.getState().layout?.configById;
      onStart();
      emit!({
        playerState: {
          activeData: {
            messages: [
              { topic: "/odom", message: { speed: 4.2 } },
              { topic: "/odom", message: { speed: 4.5 } },
            ],
          },
        },
      } as unknown as MessagePipelineContext);
      return new Blob();
    });

    const result = (await tools
      .find((tool) => tool.name === "record_clip")!
      .run(
        {
          panels: [
            { paths: ["/camera"], panel_type: "Image", title: "Front" },
            { panel_id: "Plot!a" },
          ],
          format: "9:16",
        },
        new AbortController().signal,
      )) as { text: string };
    unsubscribe();
    drawn.forEach((element) => {
      element.remove();
    });

    // The clip's panel had a layout of its own, and the user's layout was never touched.
    const [madeId] = Object.keys(clipConfigs ?? {});
    expect(madeId).toMatch(/^Image!/);
    expect(clipConfigs?.[madeId!]).toEqual({ [PANEL_TITLE_CONFIG_KEY]: "Front" });
    expect(actions.addPanel).not.toHaveBeenCalled();
    expect(actions.savePanelConfigs).not.toHaveBeenCalled();
    expect(useClipPanels.getState().layout).toBeUndefined();
    expect(vi.mocked(recordClip).mock.calls[0]![0]).toEqual({
      format: "9:16",
      arrangement: "vertical",
      panelIds: [madeId, "Plot!a"],
    });
    // The panels' topics flowed while recording, and stopped after.
    expect(setSubscriptions.mock.calls.map(([, subs]) => subs)).toEqual([
      [
        { topic: "/camera", preloadType: "partial" },
        { topic: "/odom", preloadType: "partial" },
      ],
      [],
    ]);
    expect(result.text).toContain("The panels made for it are gone again.");
    expect(result.text).toContain(
      [
        "What each panel got during the clip:",
        "- Front (made for the clip): /camera: no messages during the clip, so it showed no new data",
        "- Plot (Plot!a): /odom.speed: 2 messages, last 4.5",
      ].join("\n"),
    );
  });
});
