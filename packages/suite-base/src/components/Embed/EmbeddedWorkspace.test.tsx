/** @jest-environment jsdom */

// SPDX-License-Identifier: MPL-2.0

import { render, screen } from "@testing-library/react";
import type { Mock } from "vitest";
import "@testing-library/jest-dom/vitest";

import { createDemoPlayer } from "@digitalis/suite-base/components/PanelDocs/demoPlayer";
import ThemeProvider from "@digitalis/suite-base/theme/ThemeProvider";

import EmbeddedWorkspace from "./EmbeddedWorkspace";

// The docs pages render this outside the app, so it must bring every context its parts need.
describe("EmbeddedWorkspace", () => {
  it("shows a recording with its playback bar, with no app around it", async () => {
    render(
      <ThemeProvider isDark={false}>
        <EmbeddedWorkspace
          createPlayer={() =>
            createDemoPlayer({
              topics: [],
              messages: [],
              start: { sec: 0, nsec: 0 },
              end: { sec: 10, nsec: 0 },
            })
          }
          layout={{ configById: {}, layout: undefined }}
        />
      </ThemeProvider>,
    );
    expect((await screen.findAllByTitle(/play/i)).length).toBeGreaterThan(0);

    // The test setup's ResizeObserver calls back synchronously, inside a render.
    const errors = (console.error as Mock).mock.calls.map((call) => String(call[0]));
    expect(errors.filter((message) => !message.includes("flushSync"))).toEqual([]);
    (console.error as Mock).mockClear();
  });
});
