// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { toNanoSec } from "@foxglove/rostime";
import MyLocationIcon from "@mui/icons-material/MyLocation";
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  InputAdornment,
  LinearProgress,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useAsync } from "@digitalis/hooks";
import {
  ChunkCache,
  type McapIndexedReader,
  type McapTypes,
  openCachedMcapReader,
} from "@digitalis/mcap-core";
import {
  ExportCompression,
  countTimesInRange,
  exportMcap,
  loadDecompressHandlers,
  readMessageTimes,
} from "@digitalis/mcap-support";
import { useMessagePipeline } from "@digitalis/suite-base/components/MessagePipeline";
import { selectCurrentTime } from "@digitalis/suite-base/components/MessagePipeline/selectors";
import { toError } from "@digitalis/suite-base/util/toError";

import { useStyles } from "./ExportRecordingDialog.style";
import {
  ExportReadable,
  ExportSource,
  topicFilterPattern,
  TopicEdit,
  createChunkWorkerPool,
  exportFileName,
  findDuplicateOutputTopics,
  getTopicRows,
  openExportOutput,
  toExportTopics,
} from "./exportRecording";
import { parseTimeInput } from "./parseTimeInput";
import { useTrimStoreApi } from "./trimStore";

const NS_PER_SEC = 1e9;

function parseEveryNth(text: string): number {
  const n = Math.floor(Number(text));
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

function toSecondsText(ns: bigint): string {
  return (Number(ns) / NS_PER_SEC).toFixed(3);
}

type Props = {
  source: ExportSource;
  onClose: () => void;
};

export function ExportRecordingDialog({ source, onClose }: Props): React.JSX.Element {
  const { t } = useTranslation("exportRecording");
  const { classes } = useStyles();

  const [opened, setOpened] = useState<
    { reader: McapIndexedReader; readable: ExportReadable; source: ExportSource } | Error
  >();
  useEffect(() => {
    // Closing the readable on dismiss or source change also stops its pending reads.
    const controller = new AbortController();
    const isCancelled = () => controller.signal.aborted;
    let readable: ExportReadable | undefined;
    void (async () => {
      try {
        readable = await source.open(controller.signal);
        if (isCancelled()) {
          readable.close?.();
          return;
        }
        const reader = await openCachedMcapReader({
          readable,
          decompressHandlers: await loadDecompressHandlers(),
          chunkCache: new ChunkCache(),
        });
        if (!isCancelled()) {
          setOpened({ reader, readable, source });
        }
      } catch (error) {
        readable?.close?.();
        if (!isCancelled()) {
          setOpened(toError(error));
        }
      }
    })();
    return () => {
      controller.abort();
      readable?.close?.();
      setOpened(undefined);
    };
  }, [source]);
  const value = opened instanceof Error ? undefined : opened;

  return (
    <Dialog
      open
      onClose={onClose}
      maxWidth="lg"
      fullWidth
      slotProps={{ paper: { className: classes.paper } }}
    >
      <DialogTitle>
        {t("title")}
        <Typography variant="body2" noWrap color="textSecondary">
          {source.name}
        </Typography>
      </DialogTitle>
      {opened == undefined && (
        <DialogContent>
          <Typography>{t("opening")}</Typography>
          <LinearProgress />
        </DialogContent>
      )}
      {opened instanceof Error && (
        <DialogContent>
          <Alert severity="error">{opened.message}</Alert>
        </DialogContent>
      )}
      {value && (
        <ExportForm
          source={source}
          reader={value.reader}
          readable={value.readable}
          onClose={onClose}
        />
      )}
      {!value && (
        <DialogActions>
          <Button onClick={onClose}>{t("close")}</Button>
        </DialogActions>
      )}
    </Dialog>
  );
}

function ExportForm({
  source,
  reader,
  readable,
  onClose,
}: Props & { reader: McapIndexedReader; readable: McapTypes.IReadable }): React.JSX.Element {
  const { t } = useTranslation("exportRecording");
  const { classes } = useStyles();
  const currentTime = useMessagePipeline(selectCurrentTime);

  const recordingStart = reader.statistics?.messageStartTime ?? 0n;
  const recordingEnd = reader.statistics?.messageEndTime ?? recordingStart;
  const rows = useMemo(() => getTopicRows(reader), [reader]);

  // The range is shared with the timeline's trim handles of this workspace.
  const useTrimStore = useTrimStoreApi();
  const clampNs = (ns: bigint) =>
    ns < recordingStart ? recordingStart : ns > recordingEnd ? recordingEnd : ns;
  const startNs = clampNs(useTrimStore((state) => state.start) ?? recordingStart);
  const endNs = clampNs(useTrimStore((state) => state.end) ?? recordingEnd);
  const setRange = useTrimStore((state) => state.setRange);
  // Bumped to reset a range field after invalid input.
  const [rangeFieldKey, setRangeFieldKey] = useState(0);
  const [filter, setFilter] = useState("");
  const [edits, setEdits] = useState<ReadonlyMap<string, TopicEdit>>(
    () => new Map(rows.map((row) => [row.topic, { keep: true, rename: "", everyNth: 1 }])),
  );
  const [compression, setCompression] = useState<ExportCompression>("zstd");
  const [includeAttachments, setIncludeAttachments] = useState(true);
  const [includeMetadata, setIncludeMetadata] = useState(true);

  const [busy, setBusy] = useState(false);
  // Progress lives in a ref and is shown by <ExportProgress>, so the form (with its large
  // topic table) doesn't re-render for every chunk.
  const progressRef = useRef<number | undefined>(undefined);
  const [result, setResult] = useState<{ messageCount?: number; error?: string }>();
  const abortRef = useRef<AbortController | undefined>(undefined);

  // Start the workers (and their WASM) while the user is still choosing options.
  const [pool] = useState(createChunkWorkerPool);
  // Closing the dialog any way (Escape, backdrop) cancels a running export.
  useEffect(
    () => () => {
      abortRef.current?.abort();
      pool.terminate();
    },
    [pool],
  );

  /** Commits a range field. See {@link parseTimeInput} for what can be typed or pasted. */
  const commitTime = (which: "start" | "end", text: string) => {
    // Unchanged text would round the exact range to the displayed milliseconds.
    if (text === toSecondsText((which === "start" ? startNs : endNs) - recordingStart)) {
      return;
    }
    const parsed = parseTimeInput(text, recordingStart, recordingEnd);
    if (parsed == undefined) {
      setRangeFieldKey((key) => key + 1);
      return;
    }
    commitNs(which, clampNs(parsed));
  };
  const commitNs = (which: "start" | "end", ns: bigint) => {
    if (which === "start") {
      setRange(ns, ns > endNs ? ns : endNs);
    } else {
      setRange(ns < startNs ? ns : startNs, ns);
    }
  };

  // Exact counts come from the message indexes; until they're read (or if a chunk has none),
  // estimate from the share of the recording's duration.
  const messageTimesState = useAsync(
    async () => (source.exactCounts ? await readMessageTimes(reader, readable) : undefined),
    [reader, readable, source.exactCounts],
  );
  const messageTimes = messageTimesState.value;
  const exactCounts = messageTimes != undefined;
  const rangeShare = Number(endNs - startNs) / Math.max(1, Number(recordingEnd - recordingStart));
  const inRangeCounts = useMemo(
    () =>
      new Map(
        rows.map((row) => [
          row.topic,
          messageTimes
            ? row.channelIds.reduce((sum, id) => {
                const times = messageTimes.get(id);
                return sum + (times ? countTimesInRange(times, startNs, endNs) : 0);
              }, 0)
            : Math.round(row.messageCount * rangeShare),
        ]),
      ),
    [rows, messageTimes, startNs, endNs, rangeShare],
  );
  const exportedCount = (topic: string) => {
    const edit = edits.get(topic)!;
    return edit.keep ? Math.ceil(inRangeCounts.get(topic)! / edit.everyNth) : 0;
  };
  const totalExported = rows.reduce((sum, row) => sum + exportedCount(row.topic), 0);
  const totalMessages = rows.reduce((sum, row) => sum + row.messageCount, 0);

  const topics = useMemo(() => toExportTopics(edits), [edits]);
  const duplicates = useMemo(() => findDuplicateOutputTopics(topics), [topics]);
  const filterPattern = useMemo(() => topicFilterPattern(filter), [filter]);
  const visibleRows = rows.filter((row) => filterPattern.test(row.topic));
  const exporting = busy;
  // With exact counts, don't offer to write an empty file.
  const canExport =
    topics.size > 0 && duplicates.size === 0 && !busy && (!exactCounts || totalExported > 0);

  const updateEdit = (topic: string, change: Partial<TopicEdit>) => {
    setEdits((prev) => new Map(prev).set(topic, { ...prev.get(topic)!, ...change }));
  };
  const setVisibleKeep = ({ keep }: { keep: boolean }) => {
    setEdits((prev) => {
      const next = new Map(prev);
      for (const row of visibleRows) {
        next.set(row.topic, { ...prev.get(row.topic)!, keep });
      }
      return next;
    });
  };
  const playheadNs = currentTime ? clampNs(toNanoSec(currentTime)) : undefined;

  const handleExport = async () => {
    setBusy(true);
    setResult(undefined);
    progressRef.current = undefined;
    let output;
    try {
      output = await openExportOutput(exportFileName(source.name));
    } catch (err) {
      setResult({ error: String(err) });
    }
    if (!output) {
      setBusy(false);
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    progressRef.current = 0;
    try {
      const { messageCount } = await exportMcap(reader, readable, output.writable, {
        topics,
        startTime: startNs,
        endTime: endNs,
        includeAttachments,
        includeMetadata,
        compression,
        processChunk: pool.processChunk,
        concurrency: pool.concurrency,
        onProgress: (fraction) => {
          progressRef.current = fraction;
        },
        signal: controller.signal,
      });
      await output.close();
      setResult({ messageCount });
    } catch (err) {
      await output.abort().catch(() => {});
      progressRef.current = undefined;
      setResult({ error: controller.signal.aborted ? undefined : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleClose = () => {
    abortRef.current?.abort();
    onClose();
  };

  return (
    <>
      <DialogContent className={classes.content}>
        <Stack className={classes.fill} spacing={2} useFlexGap>
          {/* Aligned to the inputs' bottom edge, since this theme draws labels above them. */}
          <Stack direction="row" spacing={1.5} useFlexGap style={{ alignItems: "flex-end" }}>
            {(["start", "end"] as const).map((which) => (
              <Tooltip key={which} title={t("timeInputHelp")} placement="top" enterDelay={600}>
                <TextField
                  // Uncontrolled, so typing doesn't move the timeline until the value is committed.
                  key={`${which}-${which === "start" ? startNs : endNs}-${rangeFieldKey}`}
                  label={t(which)}
                  size="small"
                  className={classes.timeField}
                  defaultValue={toSecondsText(
                    (which === "start" ? startNs : endNs) - recordingStart,
                  )}
                  disabled={exporting}
                  onBlur={(event) => {
                    commitTime(which, event.target.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      commitTime(which, (event.target as HTMLInputElement).value);
                    }
                  }}
                  slotProps={{
                    input: {
                      startAdornment: <InputAdornment position="start">s</InputAdornment>,
                      endAdornment: (
                        <InputAdornment position="end">
                          <Tooltip title={t("setToPlayhead")}>
                            <span>
                              <IconButton
                                size="small"
                                aria-label={t("setToPlayhead")}
                                disabled={playheadNs == undefined || exporting}
                                onClick={() => {
                                  commitNs(which, playheadNs!);
                                }}
                              >
                                <MyLocationIcon fontSize="small" />
                              </IconButton>
                            </span>
                          </Tooltip>
                        </InputAdornment>
                      ),
                    },
                  }}
                />
              </Tooltip>
            ))}
            <Typography
              variant="body2"
              noWrap
              className={classes.rangeSummary}
              color="textSecondary"
            >
              {t("rangeSummary", {
                duration: toSecondsText(endNs - startNs),
                total: toSecondsText(recordingEnd - recordingStart),
              })}
            </Typography>
          </Stack>

          <Stack direction="row" spacing={1} useFlexGap style={{ alignItems: "center" }}>
            <TextField
              size="small"
              placeholder={t("filterTopics")}
              value={filter}
              onChange={(event) => {
                setFilter(event.target.value);
              }}
              className={classes.grow}
            />
            <Button
              size="small"
              disabled={exporting}
              onClick={() => {
                setVisibleKeep({ keep: true });
              }}
            >
              {t("selectAll")}
            </Button>
            <Button
              size="small"
              disabled={exporting}
              onClick={() => {
                setVisibleKeep({ keep: false });
              }}
            >
              {t("selectNone")}
            </Button>
            <Typography variant="body2" noWrap color="textSecondary">
              {t("topicsSelected", { selected: topics.size, total: rows.length })}
              {" · "}
              {t(
                exactCounts
                  ? "messagesSummary"
                  : messageTimesState.loading
                    ? "messagesSummaryCounting"
                    : "messagesSummaryApprox",
                {
                  exported: totalExported.toLocaleString(),
                  total: totalMessages.toLocaleString(),
                },
              )}
            </Typography>
          </Stack>

          <TableContainer className={classes.fill}>
            <Table size="small" stickyHeader>
              <TableHead>
                <TableRow>
                  <TableCell padding="checkbox" />
                  <TableCell>{t("topic")}</TableCell>
                  <TableCell>{t("schema")}</TableCell>
                  <TableCell align="right">{t("messages")}</TableCell>
                  <TableCell>{t("renameTo")}</TableCell>
                  <TableCell>{t("everyNth")}</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {visibleRows.map((row) => {
                  const edit = edits.get(row.topic)!;
                  const output = edit.rename.trim() || row.topic;
                  const inRange = inRangeCounts.get(row.topic)!;
                  const exported = exportedCount(row.topic);
                  return (
                    <TableRow
                      key={row.topic}
                      hover
                      className={exported === 0 ? classes.inactive : undefined}
                    >
                      <TableCell padding="checkbox">
                        <Checkbox
                          size="small"
                          checked={edit.keep}
                          disabled={exporting}
                          slotProps={{ input: { "aria-label": row.topic } }}
                          onChange={(_, keep) => {
                            updateEdit(row.topic, { keep });
                          }}
                        />
                      </TableCell>
                      <TableCell className={classes.wrap}>{row.topic}</TableCell>
                      <TableCell className={classes.wrap}>{row.schemaName}</TableCell>
                      <TableCell align="right" className={classes.count}>
                        {edit.keep && inRange === 0 ? (
                          t("noneInRange")
                        ) : (
                          <Tooltip
                            title={t("countTooltip", {
                              inRange: inRange.toLocaleString(),
                              total: row.messageCount.toLocaleString(),
                            })}
                          >
                            <span>
                              {exactCounts ? "" : "≈ "}
                              {exported.toLocaleString()}
                              <span className={classes.countTotal}>
                                {" / "}
                                {row.messageCount.toLocaleString()}
                              </span>
                            </span>
                          </Tooltip>
                        )}
                      </TableCell>
                      <TableCell>
                        <TextField
                          size="small"
                          variant="standard"
                          placeholder={row.topic}
                          value={edit.rename}
                          disabled={!edit.keep || exporting}
                          error={edit.keep && duplicates.has(output)}
                          onChange={(event) => {
                            updateEdit(row.topic, { rename: event.target.value });
                          }}
                        />
                      </TableCell>
                      <TableCell>
                        <TextField
                          size="small"
                          variant="standard"
                          type="number"
                          value={edit.everyNth}
                          disabled={!edit.keep || exporting}
                          slotProps={{ htmlInput: { min: 1, step: 1 } }}
                          className={classes.everyNth}
                          onChange={(event) => {
                            updateEdit(row.topic, {
                              everyNth: parseEveryNth(event.target.value),
                            });
                          }}
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
          {topics.size === 0 && <Alert severity="warning">{t("noTopics")}</Alert>}
          {duplicates.size > 0 && (
            <Alert severity="error">
              {t("duplicateTopics", { topics: [...duplicates].join(", ") })}
            </Alert>
          )}

          <ExportProgress progressRef={progressRef} running={busy} />
          {result?.messageCount != undefined && (
            <Alert severity="success">{t("done", { count: result.messageCount })}</Alert>
          )}
          {result?.error != undefined && <Alert severity="error">{result.error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions className={classes.actions}>
        <TextField
          select
          size="small"
          // No label: this theme draws labels above inputs, which breaks the footer's line.
          slotProps={{ htmlInput: { "aria-label": t("compression") } }}
          value={compression}
          disabled={exporting}
          onChange={(event) => {
            setCompression(event.target.value as ExportCompression);
          }}
          className={classes.compression}
        >
          <MenuItem value="zstd">{t("compressionZstd")}</MenuItem>
          <MenuItem value="none">{t("compressionNone")}</MenuItem>
        </TextField>
        <FormControlLabel
          control={
            <Checkbox
              checked={includeAttachments}
              disabled={exporting}
              onChange={(_, checked) => {
                setIncludeAttachments(checked);
              }}
            />
          }
          label={t("includeAttachments")}
        />
        <FormControlLabel
          control={
            <Checkbox
              checked={includeMetadata}
              disabled={exporting}
              onChange={(_, checked) => {
                setIncludeMetadata(checked);
              }}
            />
          }
          label={t("includeMetadata")}
        />
        <div className={classes.grow} />
        <Button onClick={handleClose}>{exporting ? t("cancel") : t("close")}</Button>
        <Button
          variant="contained"
          disabled={!canExport}
          onClick={() => {
            void handleExport();
          }}
        >
          {exporting ? t("exporting") : t("export")}
        </Button>
      </DialogActions>
    </>
  );
}

function ExportProgress({
  progressRef,
  running,
}: {
  progressRef: React.RefObject<number | undefined>;
  running: boolean;
}): React.JSX.Element | null {
  const [progress, setProgress] = useState(progressRef.current);
  useEffect(() => {
    setProgress(progressRef.current);
    if (!running) {
      return;
    }
    const interval = setInterval(() => {
      setProgress(progressRef.current);
    }, 100);
    return () => {
      clearInterval(interval);
    };
  }, [progressRef, running]);
  return progress == undefined ? null : (
    <LinearProgress variant="determinate" value={Math.min(100, progress * 100)} />
  );
}
