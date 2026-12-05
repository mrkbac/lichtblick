/** @vitest-environment jsdom */

// SPDX-License-Identifier: MPL-2.0

import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import type { Mock } from "vitest";

import { useAppConfigurationValue } from "@lichtblick/suite-base/hooks/useAppConfigurationValue";

import { AgentSettings, moveItem } from "./AgentSettings";
import { ModelInfo } from "./models";
import {
  ALWAYS_ALLOW_SETTING,
  ENDPOINTS_SETTING,
  KEY_SETTING,
  MODEL_SETTING,
  PROMPTS_SETTING,
  ZDR_SETTING,
} from "./settingKeys";

vi.mock("@lichtblick/suite-base/hooks/useAppConfigurationValue", () => ({
  useAppConfigurationValue: vi.fn(),
}));
vi.mock("@lichtblick/suite-base/context/Workspace/useWorkspaceActions", () => ({
  useWorkspaceActions: () => ({
    dialogActions: { preferences: { open: vi.fn(), close: vi.fn() } },
    sidebarActions: { right: { selectItem: vi.fn() } },
  }),
}));
vi.mock("./openrouter", async (original) => ({
  ...(await original<typeof import("./openrouter")>()),
  getSpendable: async () => 0,
}));
vi.mock("./models", async (original) => ({
  ...(await original<typeof import("./models")>()),
  listToolModels: async () => [model("paid/model", "paid"), model("free/model", "free")],
}));

function model(id: string, price: "free" | "paid"): ModelInfo {
  const free = price === "free";
  const info = { id, name: id, provider: "", free, inputPerM: 0, outputPerM: 0 };
  return { ...info, contextLength: 1, vision: false, zdr: false, created: 0 };
}

/** App settings kept in a plain object, so a change re-renders like the real hook */
let config: Record<string, unknown> = {};
function useFakeConfig(key: string) {
  const [, rerender] = useState(0);
  return [
    config[key],
    async (value: unknown) => {
      config = { ...config, [key]: value };
      rerender((n) => n + 1);
    },
  ];
}

/** Rendered once the model list has loaded */
async function renderSettings() {
  const result = render(<AgentSettings />);
  await act(async () => {});
  return result;
}

beforeEach(() => {
  config = {};
  (useAppConfigurationValue as Mock).mockImplementation(useFakeConfig);
});

describe("moveItem", () => {
  it("moves one item", () => {
    expect(moveItem(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    expect(moveItem(["a", "b", "c"], 2, 1)).toEqual(["a", "c", "b"]);
  });
});

describe("AgentSettings", () => {
  it("lists always allowed actions and asks again for one", async () => {
    config[ALWAYS_ALLOW_SETTING] = JSON.stringify(["write_user_script", "look_at_panel"]);
    await renderSettings();
    expect(screen.getByText("Always allow scripts")).toBeInTheDocument();
    const row = screen.getByText("Always allow screenshots").closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Ask again" }));
    expect(config[ALWAYS_ALLOW_SETTING]).toBe(JSON.stringify(["write_user_script"]));
    expect(screen.queryByText("Always allow screenshots")).not.toBeInTheDocument();
  });

  it("reorders and removes saved questions", async () => {
    config[PROMPTS_SETTING] = JSON.stringify(["first", "second", "third"]);
    await renderSettings();
    fireEvent.click(screen.getAllByRole("button", { name: "Move down" })[0]!);
    expect(JSON.parse(config[PROMPTS_SETTING] as string)).toEqual(["second", "first", "third"]);
    fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[2]!);
    expect(JSON.parse(config[PROMPTS_SETTING] as string)).toEqual(["second", "first"]);
  });

  it("shows the model the chat answers with: a free one while there are no credits", async () => {
    config[KEY_SETTING] = "key";
    config[MODEL_SETTING] = "paid/model";
    await renderSettings();
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveValue("free/model");
  });

  it("logs out of OpenRouter", async () => {
    config[KEY_SETTING] = "key";
    await renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Log out of OpenRouter" }));
    expect(config[KEY_SETTING]).toBeUndefined();
    expect(screen.getByRole("button", { name: "Log in with OpenRouter" })).toBeInTheDocument();
  });

  it("offers only servers on this machine while no data may be retained", async () => {
    config[ENDPOINTS_SETTING] = JSON.stringify([
      { id: "local", name: "Local", baseUrl: "http://localhost:11434/v1", model: "m" },
      { id: "remote", name: "Remote", baseUrl: "https://api.example.com/v1", model: "m" },
    ]);
    const { unmount } = await renderSettings();
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "Answer with" }));
    expect(
      within(screen.getByRole("listbox"))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["OpenRouter", "Local", "Remote"]);
    unmount();

    config[ZDR_SETTING] = true;
    await renderSettings();
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "Answer with" }));
    expect(
      within(screen.getByRole("listbox"))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["OpenRouter", "Local"]);
  });
});
