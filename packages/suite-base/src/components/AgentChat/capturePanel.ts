// SPDX-License-Identifier: MPL-2.0

import { CLIP_FORMATS, ClipStage, clipSlots, fitRect } from "./clipLayout";

/** Wide enough to read a plot, small enough to keep a chat's images light. */
const MAX_WIDTH = 1024;

/** Region Capture (Chrome and Edge); not in TypeScript's DOM types yet. */
type CropTarget = object;
declare const CropTarget: { fromElement: (element: Element) => Promise<CropTarget> } | undefined;
type CroppableTrack = MediaStreamTrack & { cropTo: (target: CropTarget) => Promise<void> };

/**
 * A capture of this tab cropped to a panel, for screenshots and clips. Panels draw to WebGL and
 * worker canvases the page can't read back, so this captures the tab and has the browser crop it
 * to the panel. The crop only works on a capture of this tab, so a shared screen or other tab is
 * never used. The browser asks the user to share each time, and it needs a recent click (the
 * approval card). The caller stops the stream's tracks.
 */
async function captureElementStream(element: Element): Promise<MediaStream> {
  if (typeof CropTarget === "undefined") {
    throw new Error("This browser can't capture a single panel; Chrome and Edge can");
  }
  const target = await CropTarget.fromElement(element);
  const options = {
    video: { displaySurface: "browser" },
    audio: false,
    // Chrome: offer this tab first, so sharing it is one click, and allow no switch to another.
    preferCurrentTab: true,
    selfBrowserSurface: "include",
    surfaceSwitching: "exclude",
  } as DisplayMediaStreamOptions;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia(options);
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotAllowedError") {
      throw new Error("The user didn't share the tab, or this browser can't capture it");
    }
    throw error;
  }
  const [track] = stream.getVideoTracks() as CroppableTrack[];
  // Rejects for anything but this tab.
  try {
    await track!.cropTo(target);
  } catch {
    stopStream(stream);
    throw new Error("The user shared something other than this tab, so nothing was captured");
  }
  return stream;
}

/** A panel's element, when it is on screen: panels in a tab that isn't shown aren't. */
function panelElement(panelId: string): HTMLElement {
  const panel = document.querySelector<HTMLElement>(`[data-panel-id="${CSS.escape(panelId)}"]`);
  const rect = panel?.getBoundingClientRect();
  if (!panel || !rect || rect.width === 0 || rect.height === 0) {
    throw new Error(
      `Panel ${panelId} isn't on screen. If it is in a Tab panel, show its tab first: set the Tab panel's activeTabIdx with update_panel_config.`,
    );
  }
  return panel;
}

function stopStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

/** A JPEG data URL of what a panel shows right now. */
export async function capturePanel(panelId: string): Promise<string> {
  const stream = await captureElementStream(panelElement(panelId));
  try {
    const video = document.createElement("video");
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    if (video.videoWidth === 0 || video.videoHeight === 0) {
      throw new Error(`Panel ${panelId} isn't visible`);
    }
    const scale = Math.min(1, MAX_WIDTH / video.videoWidth);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    stopStream(stream);
  }
}

/** MP4 shares inline in more places (chat apps, issue trackers); Chrome before 126 has only WebM. */
const CLIP_TYPES = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"];

/**
 * Above all app chrome: the playback bar (z-index 100000) and anything else the app floats over
 * the layout must not draw into the clip.
 */
const STAGE_Z = 2147483000;

/**
 * Lays the panels out at the clip's aspect ratio for as long as it records: each panel moves to a
 * fixed slot of a stage over the layout and draws itself at that size, so a panel squeezed into a
 * thin column still records as a full frame. The stage is as large as fits the layout area, but no
 * larger than the clip in CSS pixels. It follows the layout area when the window resizes: sharing
 * the tab makes Chrome show a bar that shrinks the page right after the stage is laid out.
 * Returns the stage and a function that puts everything back.
 */
function stagePanels({ format, arrangement, panelIds }: ClipStage): {
  stage: HTMLElement;
  unstage: () => void;
} {
  const panels = panelIds.map(panelElement);
  for (const panel of panels) {
    const outer = panel.parentElement?.closest<HTMLElement>("[data-panel-id]");
    if (outer && panels.includes(outer)) {
      throw new Error(
        `${panel.dataset.panelId} is inside ${outer.dataset.panelId}; list one of them, not both`,
      );
    }
  }
  const layoutArea = document.querySelector('[data-testid="workspace-panels"]');
  if (!layoutArea) {
    throw new Error("No layout is shown");
  }

  const backdrop = document.createElement("div");
  const stage = document.createElement("div");
  document.body.append(backdrop, stage);

  const restyled = new Map<HTMLElement, string>();
  /** Sets `css` over the element's own style; again replaces the previous `css`. */
  const restyle = (element: HTMLElement, css: string) => {
    if (!restyled.has(element)) {
      restyled.set(element, element.style.cssText);
    }
    element.style.cssText = restyled.get(element)! + css;
  };
  // Ancestors with a z-index (panel roots have 1, app containers 0) would keep a panel under the
  // stage, so they lose it while recording.
  for (const panel of panels) {
    for (let outer = panel.parentElement; outer; outer = outer.parentElement) {
      if (getComputedStyle(outer).zIndex !== "auto") {
        restyle(outer, "z-index: auto;");
      }
    }
  }
  const slots = clipSlots(panels.length, arrangement);
  const place = () => {
    // The stage covers the layout area so the moved panels' empty slots don't show.
    const { x, y, width, height } = layoutArea.getBoundingClientRect();
    const frame = fitRect(CLIP_FORMATS[format], { x, y, width, height }, 1);
    backdrop.style.cssText = `position: fixed; left: ${x}px; top: ${y}px; width: ${width}px; height: ${height}px; background: #000; z-index: ${STAGE_Z};`;
    stage.style.cssText = `position: fixed; left: ${frame.x}px; top: ${frame.y}px; width: ${frame.width}px; height: ${frame.height}px; background: #000; z-index: ${STAGE_Z + 1}; pointer-events: none;`;
    panels.forEach((panel, i) => {
      const slot = slots[i]!;
      // Whole pixels, so neighbors share an edge without a gap.
      const x0 = Math.round(frame.x + slot.x * frame.width);
      const y0 = Math.round(frame.y + slot.y * frame.height);
      const x1 = Math.round(frame.x + (slot.x + slot.width) * frame.width);
      const y1 = Math.round(frame.y + (slot.y + slot.height) * frame.height);
      restyle(
        panel,
        `position: fixed; left: ${x0}px; top: ${y0}px; width: ${x1 - x0}px; height: ${y1 - y0}px; right: auto; bottom: auto; z-index: ${STAGE_Z + 2};`,
      );
    });
  };
  place();
  window.addEventListener("resize", place);
  return {
    stage,
    unstage: () => {
      window.removeEventListener("resize", place);
      backdrop.remove();
      stage.remove();
      for (const [element, css] of restyled) {
        element.style.cssText = css;
      }
    },
  };
}

/**
 * A short video of panels at a fixed size: records from when the user shares the tab, calls
 * `onStart` (to start playback), and stops after `durationMs` or on abort. The tab capture is
 * drawn onto a canvas of the clip's size, so the video has that size exactly. Small enough to
 * share: about 4 Mbit/s.
 */
export async function recordClip(
  request: ClipStage,
  { durationMs, onStart, signal }: { durationMs: number; onStart: () => void; signal: AbortSignal },
): Promise<Blob> {
  const mimeType = CLIP_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
  if (mimeType == undefined) {
    throw new Error("This browser can't record video");
  }
  const { stage, unstage } = stagePanels(request);
  let frameRequest: number | undefined;
  let stream: MediaStream | undefined;
  try {
    stream = await captureElementStream(stage);
    // Stop can come while the user answers the share prompt.
    if (signal.aborted) {
      throw new Error("Recording stopped");
    }
    const video = document.createElement("video");
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    const size = CLIP_FORMATS[request.format];
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d")!;
    const draw = () => {
      // The stage has the clip's aspect ratio, so this only scales; it letterboxes if the
      // capture's size is off by a pixel.
      const { x, y, width, height } = fitRect(
        video.videoWidth > 0 ? { width: video.videoWidth, height: video.videoHeight } : size,
        { x: 0, y: 0, ...size },
      );
      context.fillStyle = "#000";
      context.fillRect(0, 0, size.width, size.height);
      context.drawImage(video, x, y, width, height);
      frameRequest = requestAnimationFrame(draw);
    };
    draw();

    const recorder = new MediaRecorder(canvas.captureStream(30), {
      mimeType,
      videoBitsPerSecond: 4_000_000,
    });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      chunks.push(event.data);
    };
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => {
        resolve();
      };
    });
    const stop = () => {
      if (recorder.state === "recording") {
        recorder.stop();
      }
    };
    recorder.start();
    onStart();
    const timer = setTimeout(stop, durationMs);
    signal.addEventListener("abort", stop, { once: true });
    // A Stop during video.play() came before the listener; TypeScript keeps the earlier narrowing.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (signal.aborted) {
      stop();
    }
    await stopped;
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    // Stop can abort while recording; TypeScript keeps the narrowing from before the await.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (signal.aborted) {
      throw new Error("Recording stopped");
    }
    return new Blob(chunks, { type: mimeType.split(";")[0] });
  } finally {
    if (frameRequest != undefined) {
      cancelAnimationFrame(frameRequest);
    }
    if (stream) {
      stopStream(stream);
    }
    unstage();
  }
}
