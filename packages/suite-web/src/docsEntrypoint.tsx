// SPDX-License-Identifier: MPL-2.0

import { hydrateRoot } from "react-dom/client";

import {
  PanelGuideSite,
  loadSiteEntries,
  panelSlug,
  slugFromPath,
} from "@digitalis/suite-base/components/PanelDocs/PanelGuideSite";
import { initI18n } from "@digitalis/suite-base/i18n";

/**
 * Hydrates a pre-rendered panel guide page (see staticDocs.build.tsx); entrypoint.tsx loads it.
 * Not through the app's startup chunk: a guide page then loads only what it uses, at the cost of
 * the app's startup coming in more, smaller files.
 */
async function main(): Promise<void> {
  await initI18n();
  const entries = await loadSiteEntries();
  const slug = slugFromPath(window.location.pathname);
  if (slug != undefined && !entries.some((entry) => panelSlug(entry.info.title) === slug)) {
    // This panel's docs didn't load (e.g. a stale chunk after a deploy): keep the pre-rendered
    // page as it is rather than replacing it with the overview.
    return;
  }
  hydrateRoot(document.getElementById("root")!, <PanelGuideSite entries={entries} slug={slug} />);
}

void main();
