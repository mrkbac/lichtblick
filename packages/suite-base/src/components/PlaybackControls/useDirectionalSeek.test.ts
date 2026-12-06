/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Time } from "@foxglove/rostime";
import { renderHook } from "@testing-library/react";
import type { Mock } from "vitest";

import { useAppConfigurationValue } from "@digitalis/suite-base/hooks";
import WorkspaceContextProvider from "@digitalis/suite-base/providers/WorkspaceContextProvider";
import RosTimeBuilder from "@digitalis/suite-base/testing/builders/RosTimeBuilder";
import MockBroadcastChannel from "@digitalis/suite-base/util/broadcast/MockBroadcastChannel";

import { useDirectionalSeek } from "./useDirectionalSeek";

type Setup = {
  seek: Mock;
  playUntil: Mock | undefined;
  currentTime: Time | undefined;
};

(global as any).BroadcastChannel = MockBroadcastChannel;

vi.mock("@digitalis/suite-base/hooks", () => ({
  useAppConfigurationValue: vi.fn(),
}));

describe("useDirectionalSeek", () => {
  const mockSeek = vi.fn();
  const mockPlayUntil: Mock | undefined = vi.fn();

  const mockStartTime = RosTimeBuilder.time();
  const mockEndTime = RosTimeBuilder.time();

  function setup({ seek, playUntil, currentTime }: Setup) {
    const getTimeInfo = () => ({
      startTime: mockStartTime,
      endTime: mockEndTime,
      currentTime,
    });

    const { result } = renderHook(() => useDirectionalSeek({ seek, getTimeInfo, playUntil }), {
      wrapper: WorkspaceContextProvider,
    });
    return {
      seekForward: result.current.seekForwardAction,
      seekBackward: result.current.seekBackwardAction,
    };
  }

  beforeEach(() => {
    (useAppConfigurationValue as Mock).mockReturnValue([true, vi.fn()]);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("seekForwardAction", () => {
    it("should do nothing if there's no current time", () => {
      const { seekForward } = setup({
        seek: mockSeek,
        playUntil: mockPlayUntil,
        currentTime: undefined,
      });

      seekForward();

      expect(mockPlayUntil).not.toHaveBeenCalled();
      expect(mockSeek).not.toHaveBeenCalled();
    });

    it("should call playUnitl with the target time", () => {
      const { seekForward } = setup({
        seek: mockSeek,
        playUntil: mockPlayUntil,
        currentTime: RosTimeBuilder.time(),
      });

      seekForward();

      expect(mockPlayUntil).toHaveBeenCalled();
      expect(mockSeek).not.toHaveBeenCalled();
    });

    it("should call seek with the target time", () => {
      const { seekForward } = setup({
        seek: mockSeek,
        playUntil: undefined,
        currentTime: RosTimeBuilder.time(),
      });

      seekForward();

      expect(mockPlayUntil).not.toHaveBeenCalled();
      expect(mockSeek).toHaveBeenCalled();
    });
  });

  describe("seekBackwardAction", () => {
    it("should do nothing if there's no current time", () => {
      const { seekBackward } = setup({
        seek: mockSeek,
        playUntil: mockPlayUntil,
        currentTime: undefined,
      });

      seekBackward();

      expect(mockPlayUntil).not.toHaveBeenCalled();
      expect(mockSeek).not.toHaveBeenCalled();
    });

    it("should call seek with the target time", () => {
      const { seekBackward } = setup({
        seek: mockSeek,
        playUntil: undefined,
        currentTime: RosTimeBuilder.time(),
      });

      seekBackward();

      expect(mockPlayUntil).not.toHaveBeenCalled();
      expect(mockSeek).toHaveBeenCalled();
    });
  });
});
