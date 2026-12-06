// SPDX-License-Identifier: MPL-2.0

import { createRoot } from "react-dom/client";

/** The page other sites embed (`/embed`); entrypoint.tsx loads it. */
async function main(): Promise<void> {
  // The app's startup chunk (index.tsx), which the embed's code builds on.
  const { initI18n, loadEmbedPage } = await import(
    /* webpackChunkName: "startup-app" */ "@digitalis/suite-base"
  );
  const [{ EmbedPage }] = await Promise.all([loadEmbedPage(), initI18n()]);
  createRoot(document.getElementById("root")!).render(<EmbedPage />);
}

main().catch((error: unknown) => {
  // E.g. a chunk failed to download. Nothing above loaded, so say it without the app's UI.
  console.error(error);
  document.getElementById("root")!.textContent = "The viewer failed to load. Reload to try again.";
});
