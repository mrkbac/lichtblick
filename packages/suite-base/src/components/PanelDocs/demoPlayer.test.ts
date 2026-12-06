// SPDX-License-Identifier: MPL-2.0

import { PLAYER_CAPABILITIES } from "@digitalis/suite-base/players/constants";
import { PlayerState } from "@digitalis/suite-base/players/types";

import { createDemoPlayer } from "./demoPlayer";

function listen(player: ReturnType<typeof createDemoPlayer>): PlayerState[] {
  const states: PlayerState[] = [];
  player.setListener(async (state) => {
    states.push(state);
  });
  return states;
}

/** Lets the player send what it has after the listener's last state. */
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("createDemoPlayer with a connection", () => {
  it("keeps parameters that panels set", async () => {
    const player = createDemoPlayer({ connection: { parameters: new Map([["/speed", 1]]) } });
    const states = listen(player);
    expect(states.at(-1)?.capabilities).toContain(PLAYER_CAPABILITIES.setParameters);

    player.setParameter("/speed", 2);
    await settle();
    expect(states.at(-1)?.activeData?.parameters?.get("/speed")).toBe(2);
  });

  it("sends published messages back to panels subscribed to the topic", async () => {
    const player = createDemoPlayer({ connection: {} });
    const states = listen(player);
    player.setPublishers?.([{ topic: "/chatter", schemaName: "std_msgs/String" }]);
    player.setSubscriptions([{ topic: "/chatter" }]);

    player.publish({ topic: "/chatter", msg: { data: "hello" } });
    await settle();
    const messages = states.flatMap((state) => state.activeData?.messages ?? []);
    expect(messages.map((m) => [m.topic, m.schemaName, m.message])).toEqual([
      ["/chatter", "std_msgs/String", { data: "hello" }],
    ]);
    expect(states.at(-1)?.activeData?.topics).toContainEqual({
      name: "/chatter",
      schemaName: "std_msgs/String",
    });
  });

  it("sends a topic's last message to a panel that subscribes later", async () => {
    const player = createDemoPlayer({ connection: {} });
    const states = listen(player);
    player.publish({ topic: "/chatter", msg: { data: "first" } });
    await settle();
    expect(states.flatMap((state) => state.activeData?.messages ?? [])).toEqual([]);

    player.setSubscriptions([{ topic: "/chatter" }]);
    await settle();
    expect(states.at(-1)?.activeData?.messages.map((m) => m.message)).toEqual([{ data: "first" }]);
  });

  it("waits for the listener before sending the next state", async () => {
    const player = createDemoPlayer({ connection: {} });
    let rendering = false;
    let overlapped = false;
    let calls = 0;
    player.setListener(async () => {
      overlapped ||= rendering;
      rendering = true;
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 5));
      rendering = false;
    });
    player.setSubscriptions([{ topic: "/a" }]);
    player.setParameter("/x", 1);
    player.publish({ topic: "/a", msg: {} });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(overlapped).toBe(false);
    // The first state, then one for everything that changed while it rendered.
    expect(calls).toBe(2);
  });
});
