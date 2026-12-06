// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { useCallback, useEffect } from "react";

import { Time } from "@digitalis/suite";
import { useWorkspaceStore } from "@digitalis/suite-base/context/Workspace/WorkspaceContext";

import BroadcastManager from "./BroadcastManager";
import { BroadcastMessageEvent } from "./types";

type UseBroadcastProps = {
  play?: () => void;
  pause?: () => void;
  seek?: (time: Time) => void;
  playUntil?: (time: Time) => void;
};

// Listener for broadcast messages from other players
const useBroadcast = ({ play, pause, seek, playUntil }: UseBroadcastProps): void => {
  const syncInstances = useWorkspaceStore((store) => store.playbackControls.syncInstances);

  useEffect(() => {
    BroadcastManager.setShouldSync({ shouldSync: syncInstances });
  }, [syncInstances]);

  useEffect(() => {
    const handler = (message: BroadcastMessageEvent) => {
      if (message.type === "playUntil") {
        playUntil?.(message.time);
        return;
      }

      if (message.type === "play") {
        seek?.(message.time);
        play?.();
      }

      if (message.type === "pause") {
        pause?.();
        seek?.(message.time);
      }

      if (message.type === "seek") {
        seek?.(message.time);
      }
    };

    BroadcastManager.getInstance().addListener(handler);

    return () => {
      BroadcastManager.getInstance().removeListener(handler);
    };
  }, [play, pause, seek, playUntil]);
};

/**
 * Posts to the other synced instances if this workspace syncs. The manager's flag is the app's, so
 * a workspace of its own (a guide demo) must not post through it.
 */
export function usePostBroadcast(): (message: BroadcastMessageEvent) => void {
  const syncInstances = useWorkspaceStore((store) => store.playbackControls.syncInstances);
  return useCallback(
    (message: BroadcastMessageEvent) => {
      if (syncInstances) {
        BroadcastManager.getInstance().postMessage(message);
      }
    },
    [syncInstances],
  );
}

export default useBroadcast;
