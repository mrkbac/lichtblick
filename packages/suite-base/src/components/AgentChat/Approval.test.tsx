/** @jest-environment jsdom */

// SPDX-License-Identifier: MPL-2.0

import "@testing-library/jest-dom/vitest";
import { act, render, renderHook, screen } from "@testing-library/react";

import { ApprovalCard, useApprovedTools } from "./Approval";
import { ALWAYS_ALLOW_SETTING } from "./settingKeys";
import { AgentTool, ToolOutput } from "./tools";

/** App settings kept in a plain object */
let config: Record<string, string | undefined> = {};
const fakeConfiguration = {
  get: (key: string) => config[key],
  set: async (key: string, value: string | undefined) => {
    config[key] = value;
  },
};
vi.mock("@lichtblick/suite-base/context/AppConfigurationContext", () => ({
  useAppConfiguration: () => fakeConfiguration,
}));

beforeEach(() => {
  config = {};
});

function setup({ ask = true, name = "change" }: { ask?: boolean; name?: string } = {}) {
  const run = vi.fn(async () => "changed");
  const tool: AgentTool = {
    name,
    description: "",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    confirm: () => (ask ? { summary: "Change it", ask: true } : { summary: "Change it" }),
    run,
  };
  const hook = renderHook(() => useApprovedTools([tool], () => {}));
  /** Start the change; the approval card shows once React renders. */
  const start = (signal: AbortSignal) => {
    let result!: Promise<ToolOutput>;
    act(() => {
      result = hook.result.current.tools[0]!.run({}, signal);
    });
    return { result };
  };
  return { hook, run, start };
}

describe("useApprovedTools", () => {
  it("declines at once when the chat is already stopped", async () => {
    const { hook, run } = setup();
    const controller = new AbortController();
    controller.abort();
    await expect(hook.result.current.tools[0]!.run({}, controller.signal)).resolves.toContain(
      "declined",
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("changes nothing when Allow comes after Stop", async () => {
    const { hook, run, start } = setup();
    const controller = new AbortController();
    const { result } = start(controller.signal);
    const { pending } = hook.result.current;
    expect(pending).toBeDefined();
    await act(async () => {
      controller.abort();
      pending!.decide("allow");
    });
    await expect(result).resolves.toContain("declined");
    expect(run).not.toHaveBeenCalled();
  });

  it("runs the change once allowed", async () => {
    const { hook, run, start } = setup();
    const { result } = start(new AbortController().signal);
    await act(async () => {
      hook.result.current.pending!.decide("allow");
    });
    await expect(result).resolves.toBe("changed");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("asks again every time", async () => {
    const { hook, start } = setup();
    const first = start(new AbortController().signal);
    await act(async () => {
      hook.result.current.pending!.decide("allow");
    });
    await first.result;
    start(new AbortController().signal);
    expect(hook.result.current.pending).toBeDefined();
  });

  it("stops asking for a tool once always allowed, and asks again once revoked", async () => {
    const onApproved = vi.fn();
    const run = vi.fn(async () => "changed");
    const tool: AgentTool = {
      name: "write_user_script",
      description: "",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      confirm: () => ({ summary: "Change it", ask: true }),
      run,
    };
    const hook = renderHook(() => useApprovedTools([tool], onApproved));
    const runOnce = async () =>
      await hook.result.current.tools[0]!.run({}, new AbortController().signal);

    let first!: Promise<ToolOutput>;
    act(() => {
      first = runOnce();
    });
    expect(hook.result.current.pending?.tool).toBe("write_user_script");
    await act(async () => {
      hook.result.current.pending!.decide("always");
    });
    await expect(first).resolves.toBe("changed");
    expect(config[ALWAYS_ALLOW_SETTING]).toBe(JSON.stringify(["write_user_script"]));

    // No card: it runs at once, and Undo still gets its snapshot.
    await expect(runOnce()).resolves.toBe("changed");
    expect(hook.result.current.pending).toBeUndefined();
    expect(onApproved).toHaveBeenCalledTimes(2);

    // Revoked in the settings: the card is back.
    config = {};
    act(() => {
      void runOnce();
    });
    expect(hook.result.current.pending).toBeDefined();
  });

  it("declines an always allowed tool when the chat is already stopped", async () => {
    config[ALWAYS_ALLOW_SETTING] = JSON.stringify(["write_user_script"]);
    const { hook, run } = setup({ name: "write_user_script" });
    const controller = new AbortController();
    controller.abort();
    await expect(hook.result.current.tools[0]!.run({}, controller.signal)).resolves.toContain(
      "declined",
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("asks every time for a tool not offered Always allow, whatever the setting says", () => {
    config[ALWAYS_ALLOW_SETTING] = JSON.stringify(["change"]);
    const { hook, start } = setup();
    start(new AbortController().signal);
    expect(hook.result.current.pending).toBeDefined();
  });

  it("runs layout changes at once, which Undo can take back", async () => {
    const onApproved = vi.fn();
    const run = vi.fn(async () => "moved");
    const tool: AgentTool = {
      name: "move",
      description: "",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      confirm: () => ({ summary: "Move it" }),
      run,
    };
    const hook = renderHook(() => useApprovedTools([tool], onApproved));
    await expect(hook.result.current.tools[0]!.run({}, new AbortController().signal)).resolves.toBe(
      "moved",
    );
    expect(hook.result.current.pending).toBeUndefined();
    expect(onApproved).toHaveBeenCalledTimes(1);
  });
});

describe("ApprovalCard", () => {
  /** Rendered once the Allow button's focus ripple has settled */
  const renderCard = async (tool: string) => {
    await act(async () => {
      render(<ApprovalCard pending={{ tool, summary: "Change it", decide: vi.fn() }} />);
    });
  };

  it("offers Always allow for a listed tool", async () => {
    await renderCard("write_user_script");
    expect(screen.getByRole("button", { name: "Always allow scripts" })).toBeInTheDocument();
  });

  it("offers no Always allow for another tool that asks", async () => {
    await renderCard("run_setting_action");
    expect(screen.getByRole("button", { name: "Allow" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /always/i })).not.toBeInTheDocument();
  });
});
