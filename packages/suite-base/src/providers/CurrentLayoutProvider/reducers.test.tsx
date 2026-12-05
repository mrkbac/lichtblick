// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/
//
// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2018-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import { LayoutData } from "@lichtblick/suite-base/context/CurrentLayoutContext/actions";
import { LayoutNode } from "@lichtblick/suite-base/types/layouts";
import { getPanelTypeFromId } from "@lichtblick/suite-base/util/layout";
import { getPanelIds } from "@lichtblick/suite-base/util/layoutTree";
import { getTabs } from "@lichtblick/suite-base/util/tabLayout";

import panelsReducer, { defaultPlaybackConfig } from "./reducers";

const emptyLayout: LayoutData = {
  configById: {},
  globalVariables: {},
  userNodes: {},
  playbackConfig: defaultPlaybackConfig,
};

const twoPanels: LayoutNode = {
  direction: "row",
  children: [{ panels: ["First!a"] }, { panels: ["Second!b"] }],
  sizes: [50, 50],
};

const fourPanels: LayoutNode = {
  direction: "row",
  children: [
    { panels: ["FirstPanel!34otwwt"] },
    {
      direction: "column",
      children: [
        {
          direction: "row",
          children: [{ panels: ["FourthPanel!abc"] }, { panels: ["ThirdPanel!ye6m1m"] }],
          sizes: [50, 50],
        },
        { panels: ["SecondPanel!2wydzut"] },
      ],
      sizes: [50, 50],
    },
  ],
  sizes: [50, 50],
};

describe("layout reducers", () => {
  describe("adds panels", () => {
    it("adds a panel to an empty layout", () => {
      const panels = panelsReducer(emptyLayout, {
        type: "ADD_PANEL",
        payload: { id: "Audio!x", config: { foo: "bar" } },
      });
      expect(panels.layout).toEqual({ panels: ["Audio!x"] });
      expect(panels.configById).toEqual({ "Audio!x": { foo: "bar" } });
    });

    it("keeps a Tab panel added with a title, before it fills its default tabs", () => {
      const panels = panelsReducer(emptyLayout, {
        type: "ADD_PANEL",
        payload: { id: "Tab!t", config: { title: "Overview" } },
      });
      expect(panels.layout).toEqual({ panels: ["Tab!t"] });
      expect(panels.configById).toEqual({ "Tab!t": { title: "Overview" } });
    });

    it("adds a panel on the left of the layout by default", () => {
      const panels = panelsReducer(
        { ...emptyLayout, layout: twoPanels },
        { type: "ADD_PANEL", payload: { id: "Audio!x" } },
      );
      expect(getPanelIds(panels.layout)).toEqual(["Audio!x", "First!a", "Second!b"]);
    });

    it("adds a window panel without taking space from the layout", () => {
      const panels = panelsReducer(
        { ...emptyLayout, layout: { ...twoPanels, sizes: [30, 70] } },
        { type: "ADD_PANEL", payload: { id: "Tab!w", config: { isWindow: true } } },
      );
      expect(panels.layout).toMatchObject({ sizes: [0, 30, 70] });
    });

    it("adds a panel next to a target or as a tab", () => {
      const below = panelsReducer(
        { ...emptyLayout, layout: twoPanels },
        {
          type: "ADD_PANEL",
          payload: { id: "Audio!x", position: "bottom", targetPanelId: "First!a" },
        },
      );
      expect(below.layout).toMatchObject({
        children: [
          { direction: "column", children: [{ panels: ["First!a"] }, { panels: ["Audio!x"] }] },
          {},
        ],
      });

      const tab = panelsReducer(
        { ...emptyLayout, layout: twoPanels },
        {
          type: "ADD_PANEL",
          payload: { id: "Audio!x", position: "center", targetPanelId: "Second!b" },
        },
      );
      // Stacked panels become a Tab panel with a tab per panel, the added one shown.
      const tabPanelId = getPanelIds(tab.layout)[1]!;
      expect(tabPanelId).toMatch(/^Tab!/);
      expect(tab.configById[tabPanelId]).toEqual({
        activeTabIdx: 1,
        tabs: [
          { title: "", layout: { panels: ["Second!b"] } },
          { title: "", layout: { panels: ["Audio!x"] } },
        ],
      });
    });
  });

  it("closes panels", () => {
    const single = panelsReducer(
      { ...emptyLayout, layout: { panels: ["First!a"] }, configById: { "First!a": {} } },
      { type: "CLOSE_PANEL", payload: { id: "First!a" } },
    );
    expect(single.layout).toBeUndefined();
    expect(single.configById).toEqual({});

    const multi = panelsReducer(
      { ...emptyLayout, layout: twoPanels },
      { type: "CLOSE_PANEL", payload: { id: "Second!b" } },
    );
    expect(multi.layout).toEqual({ panels: ["First!a"] });
  });

  it("groups panels as tabs", () => {
    const panels = panelsReducer(
      { ...emptyLayout, layout: fourPanels },
      {
        type: "GROUP_PANELS",
        payload: {
          targetPanelId: "ThirdPanel!ye6m1m",
          panelIds: ["FirstPanel!34otwwt", "SecondPanel!2wydzut"],
        },
      },
    );
    const tabPanelId = getPanelIds(panels.layout)[1]!;
    expect(getPanelIds(panels.layout)).toEqual(["FourthPanel!abc", tabPanelId]);
    expect(panels.configById[tabPanelId]).toMatchObject({
      activeTabIdx: 0,
      tabs: [
        { layout: { panels: ["ThirdPanel!ye6m1m"] } },
        { layout: { panels: ["FirstPanel!34otwwt"] } },
        { layout: { panels: ["SecondPanel!2wydzut"] } },
      ],
    });
  });

  it("saves and overwrites user nodes", () => {
    let panels: LayoutData = { ...emptyLayout };
    const firstPayload = { foo: { name: "foo", sourceCode: "bar" } };
    const secondPayload = { bar: { name: "bar", sourceCode: "baz" } };

    panels = panelsReducer(panels, {
      type: "SET_USER_NODES",
      payload: firstPayload,
    });
    expect(panels.userNodes).toEqual(firstPayload);

    panels = panelsReducer(panels, {
      type: "SET_USER_NODES",
      payload: secondPayload,
    });
    expect(panels.userNodes).toEqual({ ...firstPayload, ...secondPayload });
  });

  describe("panel toolbar actions", () => {
    it("can split a panel, copying its config", () => {
      const panels = panelsReducer(
        { ...emptyLayout, layout: twoPanels, configById: { "First!a": { foo: "bar" } } },
        {
          type: "SPLIT_PANEL",
          payload: { id: "First!a", direction: "column", config: { foo: "bar" } },
        },
      );
      const [first, newId] = getPanelIds(panels.layout);
      expect(first).toEqual("First!a");
      expect(getPanelTypeFromId(newId!)).toEqual("First");
      expect(newId).not.toEqual("First!a");
      expect(panels.layout).toMatchObject({
        children: [
          { direction: "column", children: [{ panels: ["First!a"] }, { panels: [newId] }] },
          {},
        ],
      });
      expect(panels.configById[newId!]).toEqual({ foo: "bar" });
    });

    it("can swap panels", () => {
      const panels = panelsReducer(
        { ...emptyLayout, layout: twoPanels, configById: { "First!a": { foo: "bar" } } },
        {
          type: "SWAP_PANEL",
          payload: { originalId: "First!a", type: "Audio", config: { baz: 1 } },
        },
      );
      const [newId, second] = getPanelIds(panels.layout);
      expect(getPanelTypeFromId(newId!)).toEqual("Audio");
      expect(second).toEqual("Second!b");
      expect(panels.configById).toEqual({ [newId!]: { baz: 1 } });
    });
  });

  describe("clearing old saved config", () => {
    it("keeps panel state identity stable when config is unchanged", () => {
      const orig: LayoutData = { ...emptyLayout, layout: fourPanels };
      const configs = [
        { id: "SecondPanel!2wydzut", config: { foo: "bar" }, defaultConfig: { foo: "" } },
        { id: "FirstPanel!34otwwt", config: { baz: true }, defaultConfig: { baz: false } },
      ];
      const panels = panelsReducer(orig, { type: "SAVE_PANEL_CONFIGS", payload: { configs } });
      const panelsTwo = panelsReducer(panels, { type: "SAVE_PANEL_CONFIGS", payload: { configs } });
      expect(panelsTwo).toBe(panels);
    });

    it("removes a panel's configById when it is removed from the layout", () => {
      let panels: LayoutData = { ...emptyLayout, layout: fourPanels };
      panels = panelsReducer(panels, {
        type: "SAVE_PANEL_CONFIGS",
        payload: {
          configs: [
            { id: "SecondPanel!2wydzut", config: { foo: "bar" } },
            { id: "FirstPanel!34otwwt", config: { baz: true } },
          ],
        },
      });
      panels = panelsReducer(panels, {
        type: "CHANGE_PANEL_LAYOUT",
        payload: {
          layout: {
            direction: "row",
            children: [{ panels: ["FirstPanel!34otwwt"] }, { panels: ["SecondPanel!2wydzut"] }],
          },
        },
      });
      expect(panels.configById).toEqual({
        "SecondPanel!2wydzut": { foo: "bar" },
        "FirstPanel!34otwwt": { baz: true },
      });
      panels = panelsReducer(panels, {
        type: "CHANGE_PANEL_LAYOUT",
        payload: {
          layout: {
            direction: "row",
            children: [{ panels: ["FirstPanel!34otwwt"] }, { panels: ["ThirdPanel!ye6m1m"] }],
          },
        },
      });
      expect(panels.configById).toEqual({ "FirstPanel!34otwwt": { baz: true } });
    });

    it("does not remove old configById when trimConfigById = false", () => {
      let panels: LayoutData = { ...emptyLayout, layout: { panels: ["foo!bar"] } };
      panels = panelsReducer(panels, {
        type: "SAVE_PANEL_CONFIGS",
        payload: { configs: [{ id: "foo!bar", config: { foo: "baz" } }] },
      });
      panels = panelsReducer(panels, {
        type: "CHANGE_PANEL_LAYOUT",
        payload: { layout: fourPanels, trimConfigById: false },
      });
      expect(panels.configById).toEqual({ "foo!bar": { foo: "baz" } });
    });
  });

  describe("Tab panels", () => {
    // Root: Tab!t beside A!1. Tab!t has two tabs; the first holds B!1 and C!1 side by side.
    const withTabs: LayoutData = {
      ...emptyLayout,
      layout: { direction: "row", children: [{ panels: ["Tab!t"] }, { panels: ["A!1"] }] },
      configById: {
        "Tab!t": {
          activeTabIdx: 0,
          tabs: [
            {
              title: "one",
              layout: {
                direction: "row",
                children: [{ panels: ["B!1"] }, { panels: ["C!1"] }],
                sizes: [50, 50],
              },
            },
            { title: "two", layout: { panels: ["E!1"] } },
          ],
        },
        "A!1": { a: 1 },
        "E!1": { e: 1 },
        "B!1": { b: 1 },
        "C!1": { c: 1 },
      },
    };
    const tabLayout = (data: LayoutData, index: number) =>
      (data.configById["Tab!t"]!.tabs as { layout?: LayoutNode }[])[index]!.layout;

    it("keeps the configs of panels inside tabs when the root layout changes", () => {
      const result = panelsReducer(withTabs, {
        type: "CHANGE_PANEL_LAYOUT",
        payload: { layout: { panels: ["Tab!t", "A!1"] } },
      });
      expect(Object.keys(result.configById).sort()).toEqual(["A!1", "B!1", "C!1", "E!1", "Tab!t"]);
    });

    it("moves a panel from the root into the shown tab and back", () => {
      const moved = panelsReducer(withTabs, {
        type: "ADD_PANEL",
        payload: { id: "A!1", position: "bottom", targetPanelId: "B!1" },
      });
      expect(moved.layout).toEqual({ panels: ["Tab!t"] });
      expect(getPanelIds(tabLayout(moved, 0))).toEqual(["B!1", "A!1", "C!1"]);
      expect(moved.configById["A!1"]).toEqual({ a: 1 });

      const back = panelsReducer(moved, {
        type: "ADD_PANEL",
        payload: { id: "A!1", position: "right", targetPanelId: "Tab!t" },
      });
      expect(getPanelIds(back.layout)).toEqual(["Tab!t", "A!1"]);
      expect(getPanelIds(tabLayout(back, 0))).toEqual(["B!1", "C!1"]);
    });

    it("adds a panel into the shown tab", () => {
      const shown = panelsReducer(withTabs, {
        type: "SAVE_PANEL_CONFIGS",
        payload: { configs: [{ id: "Tab!t", config: { activeTabIdx: 1 } }] },
      });
      const result = panelsReducer(shown, {
        type: "ADD_PANEL",
        payload: { id: "D!1", config: { d: 1 }, tabId: "Tab!t" },
      });
      expect(getPanelIds(tabLayout(result, 1)).sort()).toEqual(["D!1", "E!1"]);
      expect(result.configById["D!1"]).toEqual({ d: 1 });
    });

    it("splits, swaps and closes panels inside a tab", () => {
      const split = panelsReducer(withTabs, {
        type: "SPLIT_PANEL",
        payload: { id: "B!1", direction: "column", config: {} },
      });
      expect(getPanelIds(tabLayout(split, 0))).toHaveLength(3);
      const swapped = panelsReducer(withTabs, {
        type: "SWAP_PANEL",
        payload: { originalId: "C!1", type: "D", config: {} },
      });
      expect(getPanelIds(tabLayout(swapped, 0))[1]).toMatch(/^D!/);
      expect(swapped.configById["C!1"]).toBeUndefined();
      const closed = panelsReducer(withTabs, { type: "CLOSE_PANEL", payload: { id: "C!1" } });
      expect(tabLayout(closed, 0)).toEqual({ panels: ["B!1"] });
      expect(closed.configById["C!1"]).toBeUndefined();
    });

    it("closing a Tab panel or one of its tabs drops the configs of the panels in it", () => {
      const closed = panelsReducer(withTabs, { type: "CLOSE_PANEL", payload: { id: "Tab!t" } });
      expect(Object.keys(closed.configById)).toEqual(["A!1"]);
      // A Tab panel with one tab left stays a Tab panel.
      const tabClosed = panelsReducer(withTabs, {
        type: "SAVE_PANEL_CONFIGS",
        payload: {
          configs: [
            { id: "Tab!t", config: { tabs: [{ title: "two", layout: { panels: ["E!1"] } }] } },
          ],
        },
      });
      expect(getPanelIds(tabClosed.layout)).toEqual(["Tab!t", "A!1"]);
      expect(Object.keys(tabClosed.configById).sort()).toEqual(["A!1", "E!1", "Tab!t"]);
    });

    it("changes the layout of a tab", () => {
      const result = panelsReducer(withTabs, {
        type: "CHANGE_PANEL_LAYOUT",
        payload: { layout: { panels: ["B!1"] }, tab: { panelId: "Tab!t", index: 0 } },
      });
      expect(tabLayout(result, 0)).toEqual({ panels: ["B!1"] });
      expect(result.configById["C!1"]).toBeUndefined();
      expect(getPanelIds(result.layout)).toEqual(["Tab!t", "A!1"]);
    });

    it("keeps the configs saved for a closed Tab panel that is being reopened", () => {
      const closed = panelsReducer(withTabs, { type: "CLOSE_PANEL", payload: { id: "Tab!t" } });
      const restored = panelsReducer(closed, {
        type: "SAVE_PANEL_CONFIGS",
        payload: {
          configs: ["Tab!t", "B!1", "C!1", "E!1"].map((id) => ({
            id,
            config: withTabs.configById[id]!,
            override: true,
          })),
        },
      });
      const reopened = panelsReducer(restored, {
        type: "ADD_PANEL",
        payload: { id: "Tab!t", position: "left", targetPanelId: "A!1" },
      });
      expect(reopened.configById).toEqual(withTabs.configById);
    });

    it("splitting a Tab panel copies the panels in its tabs", () => {
      const result = panelsReducer(withTabs, {
        type: "SPLIT_PANEL",
        payload: { id: "Tab!t", direction: "row", config: withTabs.configById["Tab!t"]! },
      });
      const copyId = getPanelIds(result.layout).find(
        (id) => id.startsWith("Tab!") && id !== "Tab!t",
      )!;
      const copyTabs = result.configById[copyId]!.tabs as { layout?: LayoutNode }[];
      const copyChildren = getPanelIds(copyTabs[0]!.layout);
      expect(copyChildren).toHaveLength(2);
      expect(copyChildren).not.toContain("B!1");
      expect(result.configById[copyChildren[0]!]).toEqual({ b: 1 });
      // Closing a panel in the copy leaves the original alone.
      const closed = panelsReducer(result, {
        type: "CLOSE_PANEL",
        payload: { id: copyChildren[0]! },
      });
      expect(getPanelIds(tabLayout(closed, 0))).toEqual(["B!1", "C!1"]);
      expect(closed.configById["B!1"]).toEqual({ b: 1 });
    });

    it("adds into a Tab panel whose saved tabs are all malformed", () => {
      const broken: LayoutData = {
        ...emptyLayout,
        layout: { panels: ["Tab!t"] },
        configById: { "Tab!t": { tabs: ["x"] } },
      };
      const result = panelsReducer(broken, {
        type: "ADD_PANEL",
        payload: { id: "D!1", tabId: "Tab!t" },
      });
      // With no tab to go into, the panel goes into a new first tab.
      expect(result.layout).toEqual({ panels: ["Tab!t"] });
      expect(getTabs(result.configById["Tab!t"])[0]?.layout).toEqual({ panels: ["D!1"] });
    });

    it("stacking onto a panel that fills a tab adds a tab to that Tab panel", () => {
      const result = panelsReducer(withTabs, {
        type: "ADD_PANEL",
        payload: { id: "F!1", position: "center", targetPanelId: "E!1" },
      });
      expect(getPanelIds(result.layout)).toEqual(["Tab!t", "A!1"]);
      expect(result.configById["Tab!t"]).toMatchObject({
        activeTabIdx: 2,
        tabs: [{ title: "one" }, { title: "two" }, { layout: { panels: ["F!1"] } }],
      });
    });

    it("keeps a monitor container while panels are added and removed", () => {
      const monitor = panelsReducer(emptyLayout, {
        type: "ADD_PANEL",
        payload: {
          id: "Tab!window",
          config: { isWindow: true, tabs: [{ title: "1" }], activeTabIdx: 0 },
        },
      });
      expect(getPanelIds(monitor.layout)).toEqual(["Tab!window"]);
      const filled = panelsReducer(monitor, {
        type: "ADD_PANEL",
        payload: { id: "Image!one", tabId: "Tab!window" },
      });
      expect(getPanelIds(filled.layout)).toEqual(["Tab!window"]);
      expect(getTabs(filled.configById["Tab!window"])[0]?.layout).toEqual({
        panels: ["Image!one"],
      });
      const empty = panelsReducer(filled, { type: "CLOSE_PANEL", payload: { id: "Image!one" } });
      expect(getPanelIds(empty.layout)).toEqual(["Tab!window"]);
      expect(getTabs(empty.configById["Tab!window"])[0]?.layout).toBeUndefined();
    });

    it("removes empty tabs", () => {
      const result = panelsReducer(withTabs, { type: "CLOSE_PANEL", payload: { id: "B!1" } });
      expect(getTabs(result.configById["Tab!t"]).map((tab) => tab.title)).toEqual(["one", "two"]);
      const both = panelsReducer(result, { type: "CLOSE_PANEL", payload: { id: "C!1" } });
      // Panels taken out of a Tab panel until one tab is left turn it back into that tab's layout.
      expect(both.layout).toEqual({
        direction: "row",
        children: [{ panels: ["E!1"] }, { panels: ["A!1"] }],
        sizes: [50, 50],
      });
    });

    it("keeps the last tab, empty, when the last panel of a one-tab Tab panel leaves", () => {
      const oneTab: LayoutData = {
        ...emptyLayout,
        layout: { direction: "row", children: [{ panels: ["Tab!t"] }, { panels: ["A!1"] }] },
        configById: {
          "Tab!t": { activeTabIdx: 0, tabs: [{ title: "one", layout: { panels: ["B!1"] } }] },
        },
      };
      const closed = panelsReducer(oneTab, { type: "CLOSE_PANEL", payload: { id: "B!1" } });
      expect(getPanelIds(closed.layout)).toEqual(["Tab!t", "A!1"]);
      expect(getTabs(closed.configById["Tab!t"])).toEqual([{ title: "one" }]);
      const moved = panelsReducer(oneTab, {
        type: "ADD_PANEL",
        payload: { id: "B!1", position: "right", targetPanelId: "A!1" },
      });
      expect(getPanelIds(moved.layout)).toEqual(["Tab!t", "A!1", "B!1"]);
      expect(getTabs(moved.configById["Tab!t"])).toEqual([{ title: "one" }]);
    });

    it("collapses only when panels taken out leave one tab, not a Tab panel set up with one", () => {
      const twoTabs: LayoutData = {
        ...emptyLayout,
        layout: { panels: ["Tab!t"] },
        configById: {
          "Tab!t": {
            activeTabIdx: 0,
            tabs: [
              { title: "a", layout: { panels: ["A!1"] } },
              { title: "b", layout: { panels: ["B!1"] } },
            ],
          },
        },
      };
      const draggedOut = panelsReducer(twoTabs, {
        type: "ADD_PANEL",
        payload: { id: "B!1", position: "right" },
      });
      expect(getPanelIds(draggedOut.layout)).toEqual(["A!1", "B!1"]);
      expect(draggedOut.configById["Tab!t"]).toBeUndefined();
      // Moving a panel between the tabs of the same Tab panel loses nothing.
      const movedAcross = panelsReducer(twoTabs, {
        type: "ADD_PANEL",
        payload: { id: "B!1", tabId: "Tab!t", tabIndex: 0 },
      });
      expect(getPanelIds(movedAcross.layout).sort()).toEqual(["A!1", "B!1"]);
      // Forward too: the emptied source tab goes, so the target tab's index shifts down by one.
      const movedForward = panelsReducer(twoTabs, {
        type: "ADD_PANEL",
        payload: { id: "A!1", tabId: "Tab!t", tabIndex: 1 },
      });
      expect(movedForward.layout).toEqual({
        direction: "row",
        children: [{ panels: ["A!1"] }, { panels: ["B!1"] }],
        sizes: [50, 50],
      });
      const ontoLaterTab = panelsReducer(twoTabs, {
        type: "ADD_PANEL",
        payload: { id: "A!1", position: "left", targetPanelId: "B!1" },
      });
      expect(ontoLaterTab.layout).toEqual(movedForward.layout);
      const oneTab = panelsReducer(
        {
          ...emptyLayout,
          layout: { panels: ["Tab!t"] },
          configById: { "Tab!t": { tabs: [{ title: "a" }] } },
        },
        { type: "ADD_PANEL", payload: { id: "A!1", tabId: "Tab!t", tabIndex: 0 } },
      );
      expect(oneTab.layout).toEqual({ panels: ["Tab!t"] });
      expect(getTabs(oneTab.configById["Tab!t"])[0]?.layout).toEqual({ panels: ["A!1"] });
    });

    it("keeps a tab that was empty already, e.g. one just added with +", () => {
      const tabs = [...getTabs(withTabs.configById["Tab!t"]), { title: "" }];
      const withEmpty = {
        ...withTabs,
        configById: { ...withTabs.configById, "Tab!t": { activeTabIdx: 2, tabs } },
      };
      const result = panelsReducer(withEmpty, { type: "CLOSE_PANEL", payload: { id: "E!1" } });
      expect(getTabs(result.configById["Tab!t"]).map((tab) => tab.title)).toEqual(["one", ""]);
      expect(result.configById["Tab!t"]!.activeTabIdx).toBe(1);
    });

    it("ignores a panel dropped onto itself", () => {
      const result = panelsReducer(withTabs, {
        type: "ADD_PANEL",
        payload: { id: "Tab!t", position: "center", targetPanelId: "Tab!t" },
      });
      expect(result).toBe(withTabs);
    });

    it("won't put a Tab panel into one of its own tabs", () => {
      const result = panelsReducer(withTabs, {
        type: "ADD_PANEL",
        payload: { id: "Tab!t", position: "center", targetPanelId: "B!1" },
      });
      expect(result).toBe(withTabs);
    });
  });
});

describe("Stack panel", () => {
  const withStack = (
    tabs: { title: string; layout?: LayoutNode; size?: number }[],
  ): LayoutData => ({
    ...emptyLayout,
    layout: { direction: "row", children: [{ panels: ["Plot!a"] }, { panels: ["Stack!s"] }] },
    configById: { "Stack!s": { arrangement: "vertical", tabs } },
  });

  it("appends a panel as a new item, also moving it from elsewhere", () => {
    const added = panelsReducer(withStack([{ title: "", layout: { panels: ["Map!m"] } }]), {
      type: "ADD_PANEL",
      payload: { id: "Plot!a", tabId: "Stack!s", tabIndex: 1 },
    });
    expect(added.layout).toEqual({ panels: ["Stack!s"] });
    expect(getTabs(added.configById["Stack!s"]).map((tab) => tab.layout)).toEqual([
      { panels: ["Map!m"] },
      { panels: ["Plot!a"] },
    ]);
  });

  it("keeps a single item and the empty Stack panel, dropping empty items and keeping sizes", () => {
    const state = withStack([
      { title: "", layout: { panels: ["Map!m"] }, size: 200 },
      { title: "", layout: { panels: ["Audio!x"] } },
    ]);
    const closed = panelsReducer(state, {
      type: "CHANGE_PANEL_LAYOUT",
      payload: { layout: undefined, tab: { panelId: "Stack!s", index: 1 } },
    });
    expect(getPanelIds(closed.layout)).toEqual(["Plot!a", "Stack!s"]);
    expect(getTabs(closed.configById["Stack!s"])).toEqual([
      { title: "", layout: { panels: ["Map!m"] }, size: 200 },
    ]);
    expect(closed.configById["Audio!x"]).toBeUndefined();

    const empty = panelsReducer(closed, {
      type: "CHANGE_PANEL_LAYOUT",
      payload: { layout: undefined, tab: { panelId: "Stack!s", index: 0 } },
    });
    expect(getPanelIds(empty.layout)).toEqual(["Plot!a", "Stack!s"]);
    expect(getTabs(empty.configById["Stack!s"])).toEqual([]);
  });

  it("stacks a panel dropped onto an item's panel within that item", () => {
    const state = withStack([{ title: "", layout: { panels: ["Map!m"] } }]);
    const result = panelsReducer(state, {
      type: "ADD_PANEL",
      payload: { id: "Plot!a", position: "center", targetPanelId: "Map!m" },
    });
    expect(result.layout).toEqual({ panels: ["Stack!s"] });
    const [item] = getTabs(result.configById["Stack!s"]);
    expect(getPanelIds(item?.layout).map(getPanelTypeFromId)).toEqual(["Tab"]);
  });
});
