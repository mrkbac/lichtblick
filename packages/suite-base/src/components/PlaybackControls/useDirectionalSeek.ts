// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Time } from "@foxglove/rostime";
import { useCallback } from "react";

import { AppSetting } from "@digitalis/suite-base/AppSetting";
import {
  clampTimeToCut,
  useTrimStoreApi,
} from "@digitalis/suite-base/components/ExportRecordingDialog/trimStore";
import {
  DIRECTION,
  jumpSeek,
} from "@digitalis/suite-base/components/PlaybackControls/sharedHelpers";
import { useAppConfigurationValue } from "@digitalis/suite-base/hooks";
import { Player } from "@digitalis/suite-base/players/types";
import { usePostBroadcast } from "@digitalis/suite-base/util/broadcast/useBroadcast";

type UseDirectionalSeek = {
  seekForwardAction: (ev?: KeyboardEvent) => void;
  seekBackwardAction: (ev?: KeyboardEvent) => void;
};

type UseDirectionalSeekProps = {
  seek: NonNullable<Player["seekPlayback"]>;
  playUntil?: Player["playUntil"];
  getTimeInfo: () => { startTime?: Time; endTime?: Time; currentTime?: Time };
};

export function useDirectionalSeek({
  seek,
  getTimeInfo,
  playUntil,
}: UseDirectionalSeekProps): UseDirectionalSeek {
  const [defaultStepSize] = useAppConfigurationValue<number>(AppSetting.DEFAULT_STEP_SIZE);
  const postBroadcast = usePostBroadcast();
  const trim = useTrimStoreApi();

  const seekForwardAction = useCallback(
    (ev?: KeyboardEvent) => {
      const { currentTime } = getTimeInfo();
      if (!currentTime) {
        return;
      }

      // If playUntil is available, we prefer to use that rather than seek, which performs a jump
      // seek.
      //
      // Playing forward up to the desired seek time will play all messages to the panels which
      // mirrors the behavior panels would expect when playing without stepping. This behavior is
      // important for some message types which convey state information.
      //
      // i.e. Skipping coordinate frame messages may result in incorrectly rendered markers or
      // missing markers altogther.

      const targetTime = clampTimeToCut(
        jumpSeek(DIRECTION.FORWARD, currentTime, ev, defaultStepSize),
        trim.getState(),
      );
      if (playUntil) {
        playUntil(targetTime);

        postBroadcast({
          type: "playUntil",
          time: targetTime,
        });
      } else {
        seek(targetTime);

        postBroadcast({
          type: "seek",
          time: targetTime,
        });
      }
    },
    [getTimeInfo, playUntil, seek, defaultStepSize, postBroadcast, trim],
  );

  const seekBackwardAction = useCallback(
    (ev?: KeyboardEvent) => {
      const { currentTime } = getTimeInfo();
      if (!currentTime) {
        return;
      }
      const targetTime = clampTimeToCut(
        jumpSeek(DIRECTION.BACKWARD, currentTime, ev, defaultStepSize),
        trim.getState(),
      );
      seek(targetTime);

      postBroadcast({
        type: "seek",
        time: targetTime,
      });
    },
    [defaultStepSize, getTimeInfo, seek, postBroadcast, trim],
  );

  return { seekForwardAction, seekBackwardAction };
}
