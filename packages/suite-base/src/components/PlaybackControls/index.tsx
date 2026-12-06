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

import { Time, compare, fromNanoSec, toNanoSec } from "@foxglove/rostime";
import ContentCutIcon from "@mui/icons-material/ContentCut";
import PauseIcon from "@mui/icons-material/Pause";
import PauseOutlinedIcon from "@mui/icons-material/PauseOutlined";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import PlayArrowOutlinedIcon from "@mui/icons-material/PlayArrowOutlined";
import RepeatIcon from "@mui/icons-material/Repeat";
import RepeatOnIcon from "@mui/icons-material/RepeatOn";
import SkipNextIcon from "@mui/icons-material/SkipNext";
import SkipNextOutlinedIcon from "@mui/icons-material/SkipNextOutlined";
import SkipPreviousIcon from "@mui/icons-material/SkipPrevious";
import SkipPreviousOutlinedIcon from "@mui/icons-material/SkipPreviousOutlined";
import { Suspense, lazy, useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { useExportSource } from "@digitalis/suite-base/components/ExportRecordingDialog/exportSource";
import {
  clampTimeToCut,
  useTrimStoreApi,
} from "@digitalis/suite-base/components/ExportRecordingDialog/trimStore";
import HoverableIconButton from "@digitalis/suite-base/components/HoverableIconButton";
import KeyListener from "@digitalis/suite-base/components/KeyListener";
import { PLAYBACK_SHORTCUTS } from "@digitalis/suite-base/components/KeyboardShortcuts/appShortcuts";
import {
  MessagePipelineContext,
  useMessagePipeline,
} from "@digitalis/suite-base/components/MessagePipeline";
import { selectPlayerPresence } from "@digitalis/suite-base/components/MessagePipeline/selectors";
import SyncInstanceToggle from "@digitalis/suite-base/components/PlaybackControls/SwitchSyncInstances/SyncInstanceToggle";
import { useStyles } from "@digitalis/suite-base/components/PlaybackControls/index.style";
import { useDirectionalSeek } from "@digitalis/suite-base/components/PlaybackControls/useDirectionalSeek";
import PlaybackSpeedControls from "@digitalis/suite-base/components/PlaybackSpeedControls";
import Stack from "@digitalis/suite-base/components/Stack";
import {
  WorkspaceContextStore,
  useWorkspaceStore,
} from "@digitalis/suite-base/context/Workspace/WorkspaceContext";
import { useWorkspaceActions } from "@digitalis/suite-base/context/Workspace/useWorkspaceActions";
import { PLAYER_CAPABILITIES } from "@digitalis/suite-base/players/constants";
import { Player, PlayerPresence } from "@digitalis/suite-base/players/types";
import { usePostBroadcast } from "@digitalis/suite-base/util/broadcast/useBroadcast";
import { shortcutKeyHandlers } from "@digitalis/suite-base/util/keyboardShortcuts";

import { DataSourceInfoButton } from "./DataSourceInfoButton";
import { LiveHistoryControls } from "./LiveHistoryControls";
import PlaybackTimeDisplay from "./PlaybackTimeDisplay";
import { RepeatAdapter } from "./RepeatAdapter";
import { ScrubPreviewMenu } from "./ScrubPreviewMenu";
import Scrubber from "./Scrubber";
import { TrimBar, useTrimKeyHandlers } from "./TrimRange";

// Only loads when an export is started: the export code stays out of the startup bundle
const ExportRecordingDialog = lazy(async () => ({
  default: (
    await import("@digitalis/suite-base/components/ExportRecordingDialog/ExportRecordingDialog")
  ).ExportRecordingDialog,
}));

const selectHasLiveHistory = (ctx: MessagePipelineContext) =>
  ctx.playerState.capabilities.includes(PLAYER_CAPABILITIES.liveHistory);
const selectPlaybackRepeat = (store: WorkspaceContextStore) => store.playbackControls.repeat;

type PlaybackControlsProps = Readonly<{
  play: NonNullable<Player["startPlayback"]>;
  pause: NonNullable<Player["pausePlayback"]>;
  seek: NonNullable<Player["seekPlayback"]>;
  playUntil?: Player["playUntil"];
  isPlaying: boolean;
  getTimeInfo: () => { startTime?: Time; endTime?: Time; currentTime?: Time };
  /**
   * Where the playback shortcuts listen: the whole page (default), or only the element that holds
   * these controls, for a workspace that shares the page with another (a guide demo in the app).
   */
  keyboardScope?: "page" | "parent";
}>;

export default function PlaybackControls({
  play,
  pause,
  seek,
  playUntil,
  isPlaying,
  getTimeInfo,
  keyboardScope = "page",
}: PlaybackControlsProps): React.JSX.Element {
  const presence = useMessagePipeline(selectPlayerPresence);
  const hasLiveHistory = useMessagePipeline(selectHasLiveHistory);
  const { t } = useTranslation("exportRecording");

  const { classes } = useStyles();
  const repeat = useWorkspaceStore(selectPlaybackRepeat);
  const exportSource = useExportSource();
  const useTrimStore = useTrimStoreApi();
  const cutActive = useTrimStore((state) => state.start != undefined);
  const editingCut = useTrimStore((state) => state.editing);
  const startEditingCut = useTrimStore((state) => state.startEditing);
  const stopEditingCut = useTrimStore((state) => state.stopEditing);
  const clearCut = useTrimStore((state) => state.clear);
  const exportOpen = useTrimStore((state) => state.exportOpen);
  const closeExport = useTrimStore((state) => state.closeExport);
  const trimKeyHandlers = useTrimKeyHandlers();

  // A cut belongs to the file it was made on.
  useEffect(() => {
    clearCut();
  }, [exportSource, clearCut]);

  // While a cut is set, seeking outside it lands on its nearest edge.
  const seekInCut = useCallback(
    (time: Time) => {
      seek(clampTimeToCut(time, useTrimStore.getState()));
    },
    [seek, useTrimStore],
  );
  const playUntilInCut = useMemo(
    () =>
      playUntil
        ? (time: Time) => {
            playUntil(clampTimeToCut(time, useTrimStore.getState()));
          }
        : undefined,
    [playUntil, useTrimStore],
  );
  /** Start and end of what can be played: the cut, or the whole recording. */
  const getPlayableRange = useCallback((): {
    start?: Time;
    end?: Time;
    current?: Time;
  } => {
    const { startTime, endTime, currentTime } = getTimeInfo();
    const cut = useTrimStore.getState();
    return {
      start: cut.start != undefined ? fromNanoSec(cut.start) : startTime,
      end: cut.end != undefined ? fromNanoSec(cut.end) : endTime,
      current: currentTime,
    };
  }, [getTimeInfo, useTrimStore]);

  const toggleCutEditing = useCallback(() => {
    if (editingCut) {
      stopEditingCut();
      return;
    }
    const { startTime, endTime } = getTimeInfo();
    if (startTime && endTime) {
      startEditingCut(toNanoSec(startTime), toNanoSec(endTime));
    }
  }, [editingCut, getTimeInfo, startEditingCut, stopEditingCut]);

  const {
    playbackControlActions: { setRepeat },
  } = useWorkspaceActions();
  const postBroadcast = usePostBroadcast();

  const toggleRepeat = useCallback(() => {
    setRepeat((old) => !old);
  }, [setRepeat]);

  const togglePlayPause = useCallback(() => {
    const { start, end, current } = getPlayableRange();

    if (isPlaying) {
      pause();

      postBroadcast({
        type: "pause",
        time: current!,
      });
    } else {
      // if we are at the end, we need to go back to start (on a live source the end is live)
      let playFrom = current;
      if (!hasLiveHistory && current && end && start && compare(current, end) >= 0) {
        seek(start);
        playFrom = start;
      }
      play();

      postBroadcast({
        type: "play",
        time: playFrom!,
      });
    }
  }, [isPlaying, pause, getPlayableRange, play, seek, hasLiveHistory, postBroadcast]);

  const { seekForwardAction, seekBackwardAction } = useDirectionalSeek({
    seek: seekInCut,
    getTimeInfo,
    playUntil: playUntilInCut,
  });

  const keyDownHandlers = useMemo(() => {
    const handlers = shortcutKeyHandlers(PLAYBACK_SHORTCUTS, {
      "playback.playPause": togglePlayPause,
      "playback.stepBackward": seekBackwardAction,
      "playback.stepForward": seekForwardAction,
      "playback.seekStart": () => {
        const { start } = getPlayableRange();
        if (start) {
          seek(start);
          postBroadcast({ type: "seek", time: start });
        }
      },
      "playback.seekEnd": () => {
        const { end } = getPlayableRange();
        if (end) {
          seek(end);
          postBroadcast({ type: "seek", time: end });
        }
      },
      ...trimKeyHandlers,
    });
    if (keyboardScope === "page") {
      return handlers;
    }
    // A key this workspace handled stops here, so the page's own playback bar doesn't also act on it.
    return Object.fromEntries(
      Object.entries(handlers).map(([key, handler]) => [
        key,
        (event: KeyboardEvent) => {
          const handled = handler(event);
          // Not handled (e.g. other modifiers): the page may still use the key.
          if (handled) {
            event.stopPropagation();
          }
          return handled;
        },
      ]),
    );
  }, [
    getPlayableRange,
    keyboardScope,
    postBroadcast,
    seek,
    seekBackwardAction,
    seekForwardAction,
    togglePlayPause,
    trimKeyHandlers,
  ]);

  const disableControls = presence === PlayerPresence.ERROR;

  return (
    <>
      <RepeatAdapter
        play={play}
        pause={pause}
        seek={seek}
        repeatEnabled={repeat && !hasLiveHistory}
      />
      <KeyListener global={keyboardScope === "page"} keyDownHandlers={keyDownHandlers} />
      <div className={classes.root}>
        <div className={classes.scrubberWrapper}>
          <Scrubber onSeek={seekInCut} />
        </div>
        {exportSource && <TrimBar />}
        <Stack direction="row" alignItems="center" flex={1} gap={1}>
          <Stack direction="row" alignItems="center" flex={1} gap={0.5}>
            <DataSourceInfoButton disabled={disableControls} />
            {exportSource && (
              <HoverableIconButton
                size="small"
                title={editingCut ? t("hideCutHandles") : t("cutRecording")}
                color={cutActive ? "primary" : "inherit"}
                icon={<ContentCutIcon fontSize="small" />}
                activeIcon={<ContentCutIcon fontSize="small" />}
                onClick={toggleCutEditing}
                data-testid="trim-button"
              />
            )}
            <PlaybackTimeDisplay onSeek={seekInCut} onPause={pause} />
            {hasLiveHistory && <LiveHistoryControls play={play} seek={seek} />}
          </Stack>
          <Stack direction="row" alignItems="center" gap={1}>
            <HoverableIconButton
              disabled={disableControls}
              size="small"
              title="Seek backward"
              icon={<SkipPreviousOutlinedIcon fontSize="small" />}
              activeIcon={<SkipPreviousIcon fontSize="small" />}
              onClick={() => {
                seekBackwardAction();
              }}
              data-testid="seek-backward-button"
            />
            <HoverableIconButton
              disabled={disableControls}
              size="small"
              title={isPlaying ? "Pause" : "Play"}
              onClick={togglePlayPause}
              icon={
                isPlaying ? (
                  <PauseOutlinedIcon fontSize="small" />
                ) : (
                  <PlayArrowOutlinedIcon fontSize="small" />
                )
              }
              activeIcon={
                isPlaying ? <PauseIcon fontSize="small" /> : <PlayArrowIcon fontSize="small" />
              }
              data-testid="play-button"
            />
            <HoverableIconButton
              disabled={disableControls}
              size="small"
              title="Seek forward"
              icon={<SkipNextOutlinedIcon fontSize="small" />}
              activeIcon={<SkipNextIcon fontSize="small" />}
              onClick={() => {
                seekForwardAction();
              }}
              data-testid="seek-forward-button"
            />
          </Stack>
          <Stack direction="row" flex={1} alignItems="center" justifyContent="flex-end" gap={0.5}>
            <SyncInstanceToggle />
            <ScrubPreviewMenu />
            {!hasLiveHistory && (
              <HoverableIconButton
                size="small"
                title="Loop playback"
                color={repeat ? "primary" : "inherit"}
                onClick={toggleRepeat}
                icon={repeat ? <RepeatOnIcon fontSize="small" /> : <RepeatIcon fontSize="small" />}
              />
            )}
            <PlaybackSpeedControls />
          </Stack>
        </Stack>
        {exportOpen && exportSource && (
          <Suspense fallback={undefined}>
            <ExportRecordingDialog source={exportSource} onClose={closeExport} />
          </Suspense>
        )}
      </div>
    </>
  );
}
