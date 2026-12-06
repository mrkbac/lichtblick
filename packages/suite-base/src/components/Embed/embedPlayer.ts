// SPDX-License-Identifier: MPL-2.0

import { fromSec, Time } from "@foxglove/rostime";

import type { EmbedDataSource } from "@digitalis/suite-base/components/Embed/embedProtocol";
import type { IDataSourceFactory } from "@digitalis/suite-base/context/PlayerSelectionContext";
import CsvLocalDataSourceFactory from "@digitalis/suite-base/dataSources/CsvLocalDataSourceFactory";
import FoxgloveWebSocketDataSourceFactory from "@digitalis/suite-base/dataSources/FoxgloveWebSocketDataSourceFactory";
import McapLocalDataSourceFactory from "@digitalis/suite-base/dataSources/McapLocalDataSourceFactory";
import RemoteDataSourceFactory from "@digitalis/suite-base/dataSources/RemoteDataSourceFactory";
import Ros1LocalBagDataSourceFactory from "@digitalis/suite-base/dataSources/Ros1LocalBagDataSourceFactory";
import Ros2LocalBagDataSourceFactory from "@digitalis/suite-base/dataSources/Ros2LocalBagDataSourceFactory";
import RosbridgeDataSourceFactory from "@digitalis/suite-base/dataSources/RosbridgeDataSourceFactory";
import UlogLocalDataSourceFactory from "@digitalis/suite-base/dataSources/UlogLocalDataSourceFactory";
import { Player } from "@digitalis/suite-base/players/types";
import { extname } from "@digitalis/suite-base/util/path";

const FILE_SOURCES: IDataSourceFactory[] = [
  new McapLocalDataSourceFactory(),
  new Ros1LocalBagDataSourceFactory(),
  new Ros2LocalBagDataSourceFactory(),
  new UlogLocalDataSourceFactory(),
  new CsvLocalDataSourceFactory(),
];

/** Where a recording opens and whether it plays; live sources have neither. */
export function playbackOf(source: EmbedDataSource): { startTime?: Time; autoplay: boolean } {
  if (source.type === "live") {
    return { autoplay: false };
  }
  const { startTime, autoplay = false } = source;
  return { startTime: typeof startTime === "number" ? fromSec(startTime) : startTime, autoplay };
}

/** The player for a host's data source, made by the app's own data sources. */
export async function createEmbedPlayer(source: EmbedDataSource): Promise<Player | undefined> {
  switch (source.type) {
    case "file": {
      const files = Array.isArray(source.file) ? source.file : [source.file];
      const extension = extname(files[0]?.name ?? "").toLowerCase();
      const factory = FILE_SOURCES.find((s) => s.supportedFileTypes?.includes(extension) === true);
      if (!factory) {
        throw new Error(`Files of type "${extension}" are not supported`);
      }
      if (files.length > 1 && factory.supportsMultiFile !== true) {
        throw new Error(`Only one "${extension}" file can be opened at a time`);
      }
      return await factory.initialize({ files });
    }
    case "remote-file":
      return await new RemoteDataSourceFactory().initialize({ urls: source.urls });
    case "live": {
      if (source.transport === "parent") {
        throw new Error("Connections that the host page transports are not supported");
      }
      const factory =
        source.protocol === "rosbridge-websocket"
          ? new RosbridgeDataSourceFactory()
          : new FoxgloveWebSocketDataSourceFactory();
      return await factory.initialize({ params: { url: source.url } });
    }
  }
  // Hosts may send types this page doesn't open (e.g. hosted recordings).
  throw new Error(`Data sources of type "${(source as { type: string }).type}" are not supported`);
}
