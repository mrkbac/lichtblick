// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Time, fromNanoSec, toNanoSec } from "@foxglove/rostime";
import { createContext, useContext } from "react";
import { create, StoreApi, UseBoundStore } from "zustand";

/**
 * The cut (trim range) shared by the timeline, playback and the export dialog.
 * Times are absolute nanoseconds. While a cut is set, playback stays inside it.
 */
export type TrimState = {
  start?: bigint;
  end?: bigint;
  /** The timeline shows the cut's handles and the trim bar. */
  editing: boolean;
  exportOpen: boolean;
  setRange: (start: bigint, end: bigint) => void;
  /** Show the handles, creating a cut of `start`..`end` if there is none yet. */
  startEditing: (start: bigint, end: bigint) => void;
  /** Hide the handles. The cut stays active. */
  stopEditing: () => void;
  /** Remove the cut. */
  clear: () => void;
  openExport: () => void;
  closeExport: () => void;
};

export type TrimStore = UseBoundStore<StoreApi<TrimState>>;

/** A workspace of its own (e.g. a guide demo) gets its own cut, so it never changes the app's. */
export const createTrimStore = (): TrimStore =>
  create<TrimState>()((set) => ({
    editing: false,
    exportOpen: false,
    setRange: (start, end) => {
      set(start <= end ? { start, end } : { start: end, end: start });
    },
    startEditing: (start, end) => {
      set((state) => ({
        editing: true,
        start: state.start ?? start,
        end: state.end ?? end,
      }));
    },
    stopEditing: () => {
      set({ editing: false });
    },
    clear: () => {
      set({ editing: false, exportOpen: false, start: undefined, end: undefined });
    },
    openExport: () => {
      set({ exportOpen: true });
    },
    closeExport: () => {
      set({ exportOpen: false });
    },
  }));

/** The app's cut. */
export const useTrimStore: TrimStore = createTrimStore();

export const TrimStoreContext = createContext<TrimStore>(useTrimStore);

/** The cut of the workspace the caller is in. */
export function useTrimStoreApi(): TrimStore {
  return useContext(TrimStoreContext);
}

/**
 * Moves `start`..`end` by `delta` without changing its length, kept inside `lo`..`hi`.
 * A range longer than `lo`..`hi` stays pinned to `lo`.
 */
export function shiftRange(
  start: bigint,
  end: bigint,
  delta: bigint,
  lo: bigint,
  hi: bigint,
): [bigint, bigint] {
  const length = end - start;
  let next = start + delta;
  if (next + length > hi) {
    next = hi - length;
  }
  if (next < lo) {
    next = lo;
  }
  return [next, next + length];
}

/** Clamps `ns` into the cut, if one is set. */
export function clampToCut(ns: bigint, { start, end }: Pick<TrimState, "start" | "end">): bigint {
  if (start != undefined && ns < start) {
    return start;
  }
  if (end != undefined && ns > end) {
    return end;
  }
  return ns;
}

/**
 * Clamps a seek target into `cut`. Seek callers use it for both the local seek and what they
 * broadcast to synced instances, so all instances land on the same time.
 */
export function clampTimeToCut(time: Time, cut: Pick<TrimState, "start" | "end">): Time {
  const ns = toNanoSec(time);
  const clamped = clampToCut(ns, cut);
  return clamped === ns ? time : fromNanoSec(clamped);
}
