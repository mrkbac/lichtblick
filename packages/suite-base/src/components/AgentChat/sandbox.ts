// SPDX-License-Identifier: MPL-2.0

/**
 * Runs JavaScript the model wrote, where it can reach nothing: a worker inside a sandboxed iframe.
 * The iframe has an opaque origin (no app storage, cookies or keys) and a CSP that allows no
 * network at all, which the worker inherits; shadowing fetch alone would leave import() open.
 * The worker keeps a busy loop off the app's thread, and removing the iframe ends it.
 */

import * as Comlink from "@foxglove/comlink";

import type { TransformerWorkerApi } from "@lichtblick/suite-base/players/UserScriptPlayer/transformerWorker";
import { abortable } from "@lichtblick/suite-base/util/abortable";

/** In the worker: the model's code defines process(value, path, t) and, optionally, finish(). */
const WORKER = `
  let fns;
  onmessage = ({ data }) => {
    try {
      if (data.type === "start") {
        fns = new Function(data.code + "\\n;return { process: typeof process === 'function' ? process : undefined, finish: typeof finish === 'function' ? finish : undefined };")();
        if (!fns.process) throw new Error("The code must define function process(value, path, t)");
        postMessage({ type: "ack" });
      } else if (data.type === "batch") {
        for (const item of data.items) fns.process(item.value, item.path, item.t);
        postMessage({ type: "ack" });
      } else if (data.type === "end") {
        const result = fns.finish ? fns.finish() : undefined;
        postMessage({ type: "result", json: JSON.stringify(result, (_k, v) => typeof v === "bigint" ? String(v) : v) ?? "undefined" });
      }
    } catch (error) {
      postMessage({ type: "error", message: String(error && error.stack || error) });
    }
  };`;

const PAGE = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:">
<script>
  const worker = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(WORKER)}], { type: "text/javascript" })));
  worker.onmessage = ({ data }) => parent.postMessage(data, "*");
  worker.onerror = (event) => parent.postMessage({ type: "error", message: event.message }, "*");
  onmessage = ({ data }) => worker.postMessage(data);
  parent.postMessage({ type: "ready" }, "*");
</script>`;

export type AnalysisItem = { path: string; t: number; value: unknown };

let transpiler: Promise<Comlink.Remote<TransformerWorkerApi>> | undefined;

/**
 * The model's code as JavaScript: TypeScript types stripped, imports and exports refused, syntax
 * errors named. Uses the user scripts' compiler worker, started on first use only.
 * ponytail: the worker stays up for the session once started; close it if its memory matters.
 */
export async function transpileAnalysis(code: string, signal: AbortSignal): Promise<string> {
  // Before any work starts, the worker's first load included.
  signal.throwIfAborted();
  transpiler ??= import("@lichtblick/suite-base/players/UserScriptPlayer").then(
    ({ default: UserScriptPlayer }) => {
      const { port } = UserScriptPlayer.CreateTransformWorker();
      port.start();
      return Comlink.wrap<TransformerWorkerApi>(port);
    },
    (error: unknown) => {
      // A failed load is tried again on the next run.
      transpiler = undefined;
      throw error;
    },
  );
  const result = await abortable(
    transpiler.then(async (api) => await api.transpileAnalysis(code)),
    signal,
  ).catch((error: unknown) => {
    throw signal.aborted ? new Error("Stopped, or the code took too long to compile") : error;
  });
  if ("error" in result) {
    throw new Error(`The analysis code doesn't compile: ${result.error}`);
  }
  return result.js;
}

type Reply =
  | { type: "ready" | "ack" }
  | { type: "result"; json: string }
  | { type: "error"; message: string };

/**
 * Feed `items` batch by batch to the model's process(), then return finish()'s result as JSON.
 * Throws the code's own errors, and stops on abort or after `timeoutMs`.
 */
export async function runInSandbox(
  code: string,
  items: AsyncIterable<AnalysisItem[]>,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<string> {
  const iframe = document.createElement("iframe");
  iframe.sandbox.add("allow-scripts");
  iframe.style.display = "none";
  iframe.srcdoc = PAGE;

  let wake: ((reply: Reply) => void) | undefined;
  let failure: Error | undefined;
  /** Ends the pending source read on Stop or the timeout, so a slow source can't hold the run. */
  let interrupt: ((error: Error) => void) | undefined;
  const fail = (error: Error) => {
    failure ??= error;
    interrupt?.(failure);
    wake?.({ type: "error", message: error.message });
  };
  const onMessage = (event: MessageEvent<Reply>) => {
    if (event.source === iframe.contentWindow) {
      wake?.(event.data);
    }
  };
  const onAbort = () => {
    fail(new Error("Stopped"));
  };
  const timeout = setTimeout(() => {
    fail(new Error(`The analysis took longer than ${timeoutMs / 1000} s`));
  }, timeoutMs);
  /** The next reply; a code error or a stop throws. */
  const next = async (): Promise<Reply> => {
    const reply = await new Promise<Reply>((resolve) => {
      wake = resolve;
    });
    if (failure) {
      throw failure;
    }
    if (reply.type === "error") {
      throw new Error(`The analysis code failed: ${reply.message}`);
    }
    return reply;
  };
  const send = (message: unknown) => {
    iframe.contentWindow?.postMessage(message, "*");
  };

  window.addEventListener("message", onMessage);
  signal.addEventListener("abort", onAbort);
  try {
    signal.throwIfAborted();
    const ready = next();
    document.body.appendChild(iframe);
    await ready;
    send({ type: "start", code });
    await next();
    const iterator = items[Symbol.asyncIterator]();
    // The next batch, or the failure if Stop or the timeout comes first. Not Promise.race against
    // one long-lived promise, which would keep a reaction per batch.
    const read = async () =>
      await new Promise<IteratorResult<AnalysisItem[]>>((resolve, reject) => {
        interrupt = reject;
        iterator.next().then(resolve, reject);
      });
    try {
      for (;;) {
        if (failure) {
          throw failure;
        }
        const batch = await read();
        if (batch.done === true) {
          break;
        }
        send({ type: "batch", items: batch.value });
        await next();
      }
    } finally {
      // Ends the source's read, also one still pending after a Stop.
      void iterator.return?.().catch(() => {});
    }
    send({ type: "end" });
    const reply = await next();
    return reply.type === "result" ? reply.json : "undefined";
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", onAbort);
    window.removeEventListener("message", onMessage);
    // Ends the worker, even one stuck in a loop.
    iframe.remove();
  }
}
