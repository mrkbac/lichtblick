// SPDX-License-Identifier: MPL-2.0

import { add, fromSec } from "@foxglove/rostime";
import CheckIcon from "@mui/icons-material/Check";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import ErrorOutlineOutlinedIcon from "@mui/icons-material/ErrorOutlineOutlined";
import KeyboardArrowDownIcon from "@mui/icons-material/KeyboardArrowDown";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import ReplayIcon from "@mui/icons-material/Replay";
import SpaceDashboardOutlinedIcon from "@mui/icons-material/SpaceDashboardOutlined";
import {
  alpha,
  ButtonBase,
  Chip,
  CircularProgress,
  Button,
  Collapse,
  Dialog,
  IconButton,
  Link,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { TFunction } from "i18next";
import { useSnackbar } from "notistack";
import {
  ComponentProps,
  createContext,
  memo,
  ReactElement,
  ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import Markdown, { Components, ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { keyframes } from "tss-react";
import { makeStyles } from "tss-react/mui";

import {
  MessagePipelineContext,
  useMessagePipeline,
} from "@lichtblick/suite-base/components/MessagePipeline";
import Stack from "@lichtblick/suite-base/components/Stack";
import {
  useCurrentLayoutActions,
  useSelectedPanels,
} from "@lichtblick/suite-base/context/CurrentLayoutContext";
import clipboard from "@lichtblick/suite-base/util/clipboard";
import { getAllPanelIds, showPanel } from "@lichtblick/suite-base/util/tabLayout";
import { fontMonospace } from "@lichtblick/theme";

import { Clip } from "./Clip";
import { ChatMessage, isQuestion, ToolCall, Usage } from "./openrouter";

const fadeIn = keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });
const blink = keyframes({ "50%": { opacity: 0 } });

const useStyles = makeStyles()((theme) => ({
  user: {
    alignSelf: "flex-end",
    maxWidth: "85%",
    padding: theme.spacing(0.75, 1.25),
    borderRadius: theme.spacing(1.5),
    backgroundColor: theme.palette.action.selected,
    fontSize: theme.typography.body2.fontSize,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  question: {
    position: "relative",
    display: "flex",
    justifyContent: "flex-end",
    "&:hover [data-question-actions], &:focus-within [data-question-actions]": {
      opacity: 1,
      pointerEvents: "auto",
    },
  },
  editor: { alignSelf: "flex-end", width: "85%", gap: theme.spacing(0.5) },
  versions: {
    display: "flex",
    alignItems: "center",
    fontSize: 11,
    fontVariantNumeric: "tabular-nums",
  },
  answer: {
    fontSize: theme.typography.body2.fontSize,
    lineHeight: theme.typography.body2.lineHeight,
    overflowWrap: "anywhere",
    "& > :first-of-type": { marginTop: 0 },
    "& > :last-child": { marginBottom: 0 },
    "& p": { margin: theme.spacing(0.75, 0) },
    "& ul, & ol": { margin: theme.spacing(0.75, 0), paddingLeft: theme.spacing(2.5) },
    "& li": { margin: theme.spacing(0.25, 0) },
    "& h1, & h2, & h3, & h4": {
      fontSize: theme.typography.subtitle2.fontSize,
      fontWeight: theme.typography.fontWeightBold,
      margin: theme.spacing(1.25, 0, 0.5),
    },
    "& code": {
      fontFamily: fontMonospace,
      fontSize: "0.9em",
      padding: "0 3px",
      borderRadius: 3,
      backgroundColor: theme.palette.action.hover,
    },
    "& pre code": { padding: 0, backgroundColor: "transparent" },
    // Tables scroll on their own in a narrow sidebar instead of widening it.
    "& table": {
      display: "block",
      overflowX: "auto",
      borderCollapse: "collapse",
      fontSize: theme.typography.caption.fontSize,
      margin: theme.spacing(0.75, 0),
    },
    "& td, & th": {
      border: `1px solid ${theme.palette.divider}`,
      padding: theme.spacing(0.25, 0.75),
      textAlign: "left",
      whiteSpace: "nowrap",
    },
  },
  // Words fade in as they arrive; a caret marks where the answer is still being written.
  word: {
    animation: `${fadeIn} 150ms ease-out`,
    "@media (prefers-reduced-motion: reduce)": { animation: "none" },
  },
  streaming: {
    "& > :last-child::after": {
      content: '""',
      display: "inline-block",
      width: "0.45em",
      height: "1em",
      marginLeft: 2,
      verticalAlign: "text-bottom",
      backgroundColor: "currentColor",
      opacity: 0.7,
      animation: `${blink} 1s steps(1) infinite`,
      "@media (prefers-reduced-motion: reduce)": { animation: "none" },
    },
  },
  codeBlock: {
    margin: theme.spacing(0.75, 0),
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: theme.shape.borderRadius,
    overflow: "hidden",
    "& pre": {
      margin: 0,
      padding: theme.spacing(0.75, 1),
      maxHeight: 300,
      overflow: "auto",
      fontSize: theme.typography.caption.fontSize,
    },
  },
  codeHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: theme.spacing(0, 0.25, 0, 1),
    backgroundColor: theme.palette.action.hover,
    borderBottom: `1px solid ${theme.palette.divider}`,
    color: theme.palette.text.secondary,
    fontFamily: fontMonospace,
    fontSize: 11,
  },
  summary: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    gap: theme.spacing(0.5),
    padding: theme.spacing(0.25, 0.75, 0.25, 0.25),
    marginLeft: theme.spacing(-0.25),
    borderRadius: theme.shape.borderRadius,
    color: theme.palette.text.secondary,
    fontSize: theme.typography.caption.fontSize,
    "&:hover": { color: theme.palette.text.primary, backgroundColor: theme.palette.action.hover },
    "& > span": { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  },
  summaryIcon: {
    fontSize: 16,
    flex: "none",
    transition: theme.transitions.create("transform", {
      duration: theme.transitions.duration.shortest,
    }),
  },
  summaryOpen: { transform: "rotate(90deg)" },
  work: {
    gap: theme.spacing(0.5),
    margin: theme.spacing(0.5, 0, 0, 0.75),
    paddingLeft: theme.spacing(1.25),
    borderLeft: `1px solid ${theme.palette.divider}`,
  },
  reasoning: {
    color: theme.palette.text.secondary,
    fontSize: theme.typography.caption.fontSize,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    maxHeight: 200,
    overflowY: "auto",
  },
  steps: { gap: theme.spacing(0.25) },
  scrollerRoot: {
    position: "relative",
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
  },
  jump: {
    position: "absolute",
    bottom: theme.spacing(1),
    left: "50%",
    transform: "translateX(-50%)",
    width: 32,
    height: 32,
    backgroundColor: theme.palette.background.paper,
    border: `1px solid ${theme.palette.divider}`,
    boxShadow: theme.shadows[2],
    "&:hover": {
      backgroundColor: theme.palette.background.paper,
      color: theme.palette.text.primary,
    },
  },
  step: {
    display: "flex",
    alignItems: "center",
    gap: theme.spacing(0.75),
    minWidth: 0,
    color: theme.palette.text.secondary,
    fontSize: theme.typography.caption.fontSize,
    "& > span": { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  },
  turn: {
    position: "relative",
    "&:hover [data-answer-actions], &:focus-within [data-answer-actions]": {
      opacity: 1,
      pointerEvents: "auto",
    },
  },
  // Under older answers the row takes no space: it floats over the answer's bottom edge on hover
  // or keyboard focus. Invisible, it still takes focus, which shows it.
  actions: {
    position: "absolute",
    bottom: theme.spacing(-1.75),
    // The right end, where an answer's last line usually leaves room
    right: 0,
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    gap: theme.spacing(0.5),
    padding: theme.spacing(0, 0.75, 0, 0.25),
    borderRadius: theme.shape.borderRadius,
    backgroundColor: theme.palette.background.paper,
    border: `1px solid ${theme.palette.divider}`,
    boxShadow: theme.shadows[2],
    "& .MuiIconButton-root": { width: 28, height: 28 },
    color: theme.palette.text.secondary,
    opacity: 0,
    pointerEvents: "none",
    transition: theme.transitions.create("opacity", {
      duration: theme.transitions.duration.shortest,
    }),
  },
  // Under the last answer it stays in place and always shows.
  actionsShown: {
    position: "static",
    marginTop: theme.spacing(-1),
    marginLeft: theme.spacing(-0.75),
    padding: 0,
    border: "none",
    boxShadow: "none",
    backgroundColor: "transparent",
    opacity: 1,
    pointerEvents: "auto",
  },
  // Under a question, below the bubble so it hides none of a short question
  questionActions: { bottom: "auto", top: `calc(100% - ${theme.spacing(0.5)})` },
  actionIcon: { fontSize: 16 },
  usage: { fontSize: 11, cursor: "default", fontVariantNumeric: "tabular-nums" },
  stepIcon: { fontSize: 14, flex: "none" },
  // Times and panels in answers: small pills that read as "click to go there".
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
    padding: "0 6px 0 3px",
    borderRadius: 10,
    font: "inherit",
    fontSize: "0.92em",
    lineHeight: 1.5,
    fontVariantNumeric: "tabular-nums",
    verticalAlign: "baseline",
    transition: theme.transitions.create("background-color", {
      duration: theme.transitions.duration.shortest,
    }),
  },
  timePill: {
    color: theme.palette.primary.main,
    backgroundColor: alpha(theme.palette.primary.main, 0.12),
    "&:hover": { backgroundColor: alpha(theme.palette.primary.main, 0.22) },
  },
  panelPill: {
    color: theme.palette.text.primary,
    backgroundColor: theme.palette.action.selected,
    "&:hover": { backgroundColor: theme.palette.action.focus },
  },
  pillIcon: { fontSize: "1.1em" },
  ask: { margin: theme.spacing(0.25, 0.5, 0.25, 0) },
  attachments: {
    alignSelf: "flex-end",
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: theme.spacing(0.5),
    maxWidth: "85%",
    marginTop: theme.spacing(-1),
  },
  thumbnail: {
    borderRadius: theme.shape.borderRadius,
    overflow: "hidden",
    border: `1px solid ${theme.palette.divider}`,
    "& img": { display: "block", height: 72, maxWidth: 96, objectFit: "cover" },
  },
  zoomed: { display: "block", maxWidth: "100%", maxHeight: "85vh" },
  screenshot: {
    maxWidth: "100%",
    maxHeight: 240,
    alignSelf: "flex-start",
    borderRadius: theme.shape.borderRadius,
    border: `1px solid ${theme.palette.divider}`,
  },
  toolInput: { margin: 0, whiteSpace: "pre-wrap", maxHeight: 300, overflow: "auto" },
}));

/** Set inside an answer whose last code fence is still being written: nothing to copy yet. */
const OpenFence = createContext(false);

/** Copies text to the clipboard; its icon turns into a check for 2 s. */
function CopyButton({
  label,
  text,
  disabled = false,
}: {
  label: string;
  /** Read at the click */
  text: () => string;
  disabled?: boolean;
}): ReactElement {
  const { classes } = useStyles();
  const { t } = useTranslation("agentChat");
  const { enqueueSnackbar } = useSnackbar();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => {
      setCopied(false);
    }, 2000);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);
  return (
    <Tooltip title={copied ? t("copied") : label}>
      <span>
        <IconButton
          size="small"
          aria-label={label}
          disabled={disabled}
          onClick={() => {
            clipboard
              .copy(text())
              .then(() => {
                setCopied(true);
              })
              .catch(() => enqueueSnackbar(t("copyFailed"), { variant: "error" }));
          }}
        >
          {copied ? (
            <CheckIcon className={classes.actionIcon} />
          ) : (
            <ContentCopyIcon className={classes.actionIcon} />
          )}
        </IconButton>
      </span>
    </Tooltip>
  );
}

/** A fenced code block: its language and a copy button over the code, which scrolls on its own. */
function CodeBlock({ node, children }: ComponentProps<"pre"> & ExtraProps): ReactElement {
  const { classes } = useStyles();
  const { t } = useTranslation("agentChat");
  const open = useContext(OpenFence);
  const ref = useRef<HTMLPreElement>(null);
  const code = node?.children[0];
  const classNames = code?.type === "element" ? code.properties.className : undefined;
  const language = Array.isArray(classNames)
    ? classNames.find((name) => String(name).startsWith("language-"))
    : undefined;
  return (
    <div className={classes.codeBlock}>
      <div className={classes.codeHeader}>
        <span>{language == undefined ? "" : String(language).slice(9)}</span>
        <CopyButton
          label={t("copyCode")}
          disabled={open}
          text={() => ref.current?.textContent ?? ""}
        />
      </div>
      <pre ref={ref}>{children}</pre>
    </div>
  );
}

/**
 * Links in the agent's answers act in the app: "#t=12.3" seeks the player there, "#panel=<id>" shows
 * and selects that panel, and "#ask" sends the link's text as the user's next question.
 */
export function useMarkdownComponents(onAsk: ((text: string) => void) | undefined): Components {
  const { classes, cx } = useStyles();
  const { t } = useTranslation("agentChat");
  const { enqueueSnackbar } = useSnackbar();
  const { getCurrentLayoutState, changePanelLayout, savePanelConfigs } = useCurrentLayoutActions();
  const { setSelectedPanelIds } = useSelectedPanels();
  const seekPlayback = useMessagePipeline((ctx: MessagePipelineContext) => ctx.seekPlayback);
  const startTime = useMessagePipeline(
    (ctx: MessagePipelineContext) => ctx.playerState.activeData?.startTime,
  );
  return useMemo(
    () => ({
      pre: CodeBlock,
      a: ({ href, children }) => {
        if (href === "#ask") {
          return (
            <Chip
              size="small"
              variant="outlined"
              color="primary"
              clickable
              disabled={onAsk == undefined}
              className={classes.ask}
              label={children}
              onClick={(event) => {
                onAsk?.(event.currentTarget.textContent);
              }}
            />
          );
        }
        if (href?.startsWith("#panel=") === true) {
          let id = href.slice(7);
          try {
            id = decodeURIComponent(id);
          } catch {
            // A malformed escape from the model: keep the id as written, the click then reports it gone.
          }
          return (
            <ButtonBase
              className={cx(classes.pill, classes.panelPill)}
              onClick={() => {
                const data = getCurrentLayoutState().selectedLayout?.data;
                if (!data || !getAllPanelIds(data).includes(id)) {
                  enqueueSnackbar(t("panelGone"), { variant: "info" });
                  return;
                }
                // Brings its tab, and every tab it is nested in, to the front.
                const shown = showPanel(data, id);
                if (shown.layout !== data.layout && shown.layout != undefined) {
                  changePanelLayout({ layout: shown.layout });
                }
                const configs = Object.entries(shown.configById)
                  .filter(([panel, config]) => config !== data.configById[panel])
                  .map(([panel, config]) => ({ id: panel, config }));
                if (configs.length > 0) {
                  savePanelConfigs({ configs });
                }
                setSelectedPanelIds([id]);
              }}
            >
              <SpaceDashboardOutlinedIcon className={classes.pillIcon} />
              {children}
            </ButtonBase>
          );
        }
        if (href?.startsWith("#t=") === true) {
          const seconds = Number(href.slice(3));
          // Without a recording to seek in, the time is just text.
          if (!Number.isFinite(seconds) || !seekPlayback || !startTime) {
            return <>{children}</>;
          }
          return (
            <ButtonBase
              className={cx(classes.pill, classes.timePill)}
              title={t("jumpTo")}
              onClick={() => {
                seekPlayback(add(startTime, fromSec(seconds)));
              }}
            >
              <PlayArrowRoundedIcon className={classes.pillIcon} />
              {children}
            </ButtonBase>
          );
        }
        return (
          <Link href={href} target="_blank" rel="noopener noreferrer">
            {children}
          </Link>
        );
      },
    }),
    [
      changePanelLayout,
      classes.ask,
      classes.panelPill,
      classes.pill,
      classes.pillIcon,
      classes.timePill,
      cx,
      enqueueSnackbar,
      getCurrentLayoutState,
      onAsk,
      savePanelConfigs,
      seekPlayback,
      setSelectedPanelIds,
      startTime,
      t,
    ],
  );
}

/** What a tool call did, in words: "Read /odom.twist.twist.linear.x" */
function describeCall(call: ToolCall, t: TFunction<"agentChat">): string {
  let args: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(call.function.arguments || "{}") as unknown;
    if (parsed != undefined && typeof parsed === "object" && !Array.isArray(parsed)) {
      args = parsed as Record<string, unknown>;
    }
  } catch {
    // described by name only
  }
  const text = (key: string) => (typeof args[key] === "string" ? args[key] : "?");
  const time = typeof args.time_s === "number" ? args.time_s : "?";
  switch (call.function.name) {
    case "get_overview":
      return t("stepOverview");
    case "get_schema":
      return t("stepSchema", { name: text("schema_name") });
    case "get_messages":
      return t("stepMessages", { path: text("path") });
    case "run_analysis":
      return t("stepAnalysis", { paths: Array.isArray(args.paths) ? args.paths.join(", ") : "?" });
    case "look_at_panel":
      return t("stepLookAt");
    case "record_clip":
      return t("stepRecordClip");
    case "check_recording":
      return t("stepHealth");
    case "get_topic_timing":
      return t("stepTiming", { topics: Array.isArray(args.topics) ? args.topics.join(", ") : "?" });
    case "get_message_at":
      return t("stepMessageAt", { path: text("path"), time });
    case "seek":
      return t("stepSeek", { time });
    case "set_playing":
      return args.playing === true ? t("stepPlay") : t("stepPause");
    case "get_layout":
      return t("stepLayout");
    case "get_panel_types":
      return t("stepPanelTypes");
    case "open_in_panel":
      return t("stepOpenIn", { paths: Array.isArray(args.paths) ? args.paths.join(", ") : "?" });
    case "add_panel":
      return t("stepAddPanel", { type: text("panel_type") });
    case "update_panel_config":
      return t("stepUpdatePanel", { panel: text("panel_id") });
    case "close_panel":
      return t("stepClosePanel", { panel: text("panel_id") });
    case "arrange_layout":
      return t("stepArrange");
    case "set_variables":
      return t("stepVariables");
    case "write_user_script":
      return t("stepScript", { name: text("name") });
    default:
      return call.function.name;
  }
}

/** One tool call as a quiet line: what it did and whether it worked, the arguments on hover. */
function ToolStep({ call, result }: { call: ToolCall; result: string | undefined }): ReactElement {
  const { t } = useTranslation("agentChat");
  const { classes } = useStyles();
  const failed = result?.startsWith("Error: ") === true;
  return (
    <Tooltip
      placement="left"
      title={
        <pre className={classes.toolInput}>
          {call.function.name} {call.function.arguments}
          {failed ? `\n${result}` : ""}
        </pre>
      }
    >
      <div className={classes.step}>
        {result == undefined ? (
          <CircularProgress size={12} color="inherit" className={classes.stepIcon} />
        ) : failed ? (
          <ErrorOutlineOutlinedIcon color="error" className={classes.stepIcon} />
        ) : (
          <CheckIcon className={classes.stepIcon} />
        )}
        <span>{describeCall(call, t)}</span>
      </div>
    </Tooltip>
  );
}

const compact = new Intl.NumberFormat(undefined, { notation: "compact" });

/** US$, two significant digits under a cent; a cost too small for that reads "<$0.0001". */
export function formatCost(cost: number): string {
  if (cost < 0.0001) {
    return "<$0.0001";
  }
  return `$${cost < 0.01 ? cost.toPrecision(2) : cost.toFixed(2)}`;
}

/** A message's time: the clock time today, with the date on other days. */
export function formatTime(at: number, now = Date.now()): string {
  const date = new Date(at);
  return date.toDateString() === new Date(now).toDateString()
    ? date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Seconds, to one decimal under ten: "2.1 s", "14 s" */
function formatSeconds(ms: number): string {
  const seconds = ms / 1000;
  return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s`;
}

/**
 * Markdown cut at blank lines outside code fences, so a streaming answer re-renders only its last
 * block. A line indented under the one before (a list item's second paragraph) stays with it.
 * `open`: the markdown ends inside a code fence not closed yet.
 */
export function splitBlocks(markdown: string): { blocks: string[]; open: boolean } {
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: string | undefined;
  let blank = false;
  for (const line of markdown.split("\n")) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (
      fence == undefined &&
      blank &&
      line.trim() !== "" &&
      !/^\s/.test(line) &&
      current.length > 0
    ) {
      blocks.push(current.join("\n").trimEnd());
      current = [];
    }
    if (marker != undefined && (fence == undefined || marker.startsWith(fence))) {
      fence = fence == undefined ? marker : undefined;
    }
    blank = line.trim() === "";
    current.push(line);
  }
  if (current.length > 0) {
    blocks.push(current.join("\n").trimEnd());
  }
  return { blocks, open: fence != undefined };
}

/** An HTML tree node as react-markdown hands it over; the tree's root has the same shape. */
type HtmlNode = NonNullable<ExtraProps["node"]>;

/** A rehype plugin wrapping each word in a span, so words fade in as they arrive. */
function fadeWords(className: string) {
  const split = (node: HtmlNode) => {
    if (node.tagName === "pre" || node.tagName === "code") {
      return;
    }
    node.children = node.children.flatMap((child): HtmlNode["children"] => {
      if (child.type === "text") {
        return child.value.split(/(?<=\s)(?=\S)/).map((word) => ({
          type: "element",
          tagName: "span",
          properties: { className: [className] },
          children: [{ type: "text", value: word }],
        }));
      }
      if (child.type === "element") {
        split(child);
      }
      return [child];
    });
  };
  return (tree: HtmlNode) => {
    split(tree);
  };
}

const MarkdownBlock = memo(function MarkdownBlock({
  markdown,
  components,
  wordClass,
}: {
  markdown: string;
  components: Components;
  /** Set on the block still being written */
  wordClass?: string;
}): ReactElement {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={wordClass == undefined ? [] : [[fadeWords, wordClass]]}
      components={components}
      // An image URL is a request the model chooses: injected text could leak data.
      disallowedElements={["img"]}
      unwrapDisallowed
    >
      {markdown}
    </Markdown>
  );
});

/** An answer's text. While it streams, finished blocks stay as they are and new words fade in. */
function AnswerText({
  content,
  components,
  streaming,
}: {
  content: string;
  components: Components;
  streaming: boolean;
}): ReactElement {
  const { classes, cx } = useStyles();
  const { blocks, open } = useMemo(() => splitBlocks(content), [content]);
  return (
    <div className={cx(classes.answer, streaming && classes.streaming)}>
      {blocks.map((block, i) =>
        streaming && i === blocks.length - 1 ? (
          <OpenFence.Provider key={i} value={open}>
            <MarkdownBlock markdown={block} components={components} wordClass={classes.word} />
          </OpenFence.Provider>
        ) : (
          <MarkdownBlock key={i} markdown={block} components={components} />
        ),
      )}
    </div>
  );
}

/**
 * What an answer used: `short` is the cost ("$0.0042", "free"), or the tokens when the server
 * reports no cost; `full` adds the exact tokens and cached tokens, for the hover.
 */
export function formatUsage(
  usage: Usage,
  t: TFunction<"agentChat">,
): { short: string; full: string } {
  const cost =
    usage.cost == undefined
      ? undefined
      : usage.cost === 0
        ? t("answerFree")
        : formatCost(usage.cost);
  const tokens = [t("answerTokens", { tokens: usage.tokens.toLocaleString() })];
  if (usage.cachedTokens > 0) {
    tokens.push(t("answerCached", { cached: usage.cachedTokens.toLocaleString() }));
  }
  return {
    short: cost ?? t("answerTokens", { tokens: compact.format(usage.tokens) }),
    full: [tokens.join(", "), ...(cost != undefined ? [cost] : [])].join(" · "),
  };
}

type ToolResult = ChatMessage & { role: "tool" };

/** A turn's thinking and tool calls as one row: open while the agent works, a summary once done. */
function WorkSummary({
  messages,
  results,
  active,
}: {
  messages: ChatMessage[];
  results: Map<string, ToolResult>;
  /** The agent is working on this turn now */
  active: boolean;
}): ReactElement | ReactNode {
  const { classes, cx } = useStyles();
  const { t } = useTranslation("agentChat");
  const [toggled, setToggled] = useState<boolean | undefined>();
  const rounds = messages.flatMap((message) =>
    message.role === "assistant" &&
    ((message.tool_calls?.length ?? 0) > 0 || (message.reasoning ?? "") !== "")
      ? [message]
      : [],
  );
  if (rounds.length === 0) {
    return undefined;
  }
  const calls = rounds.flatMap((round) => round.tool_calls ?? []);
  const open = toggled ?? active;
  let label: string;
  if (active) {
    const running = calls.find((call) => !results.has(call.id));
    label = running ? describeCall(running, t) : t("thinking");
  } else {
    const parts: string[] = [];
    const thoughtRounds = rounds.filter((round) => (round.reasoning ?? "") !== "");
    if (thoughtRounds.length > 0) {
      const ms = thoughtRounds.reduce((sum, round) => sum + (round.reasoningMs ?? 0), 0);
      parts.push(ms > 0 ? t("thoughtFor", { time: formatSeconds(ms) }) : t("thought"));
    }
    if (calls.length > 0) {
      // From each round's reply to its last result: the time the tools took.
      const ms = rounds.reduce((sum, round) => {
        const ends = (round.tool_calls ?? []).map((call) => results.get(call.id)?.at);
        const end = ends.at(-1);
        return round.at != undefined && end != undefined ? sum + end - round.at : sum;
      }, 0);
      parts.push(
        t("ranTools", { count: calls.length }) + (ms >= 100 ? ` · ${formatSeconds(ms)}` : ""),
      );
    }
    label = parts.join(" · ");
  }
  return (
    <div>
      <ButtonBase
        className={classes.summary}
        aria-expanded={open}
        onClick={() => {
          setToggled(!open);
        }}
      >
        {active ? (
          <CircularProgress size={12} color="inherit" className={classes.stepIcon} />
        ) : (
          <ChevronRightIcon className={cx(classes.summaryIcon, open && classes.summaryOpen)} />
        )}
        <span>{label}</span>
      </ButtonBase>
      <Collapse in={open} unmountOnExit>
        <Stack className={classes.work}>
          {rounds.map((round, i) => (
            <Stack key={i} className={classes.steps}>
              {(round.reasoning ?? "") !== "" && (
                <div className={classes.reasoning}>{round.reasoning}</div>
              )}
              {(round.tool_calls ?? []).map((call) => (
                <ToolStep key={call.id} call={call} result={results.get(call.id)?.content} />
              ))}
            </Stack>
          ))}
        </Stack>
      </Collapse>
    </div>
  );
}

/** How far from the bottom (px) still counts as reading the latest */
const FOLLOW_SLACK = 60;

/** Whether the chat is scrolled to (about) its end, so new text should keep it there */
export function isNearBottom({
  scrollHeight,
  scrollTop,
  clientHeight,
}: {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}): boolean {
  return scrollHeight - scrollTop - clientHeight <= FOLLOW_SLACK;
}

/**
 * The scrolling chat. It follows a growing answer while the user is at the end, stops when they
 * scroll up to read, and offers a button back to the latest. A new `pinKey` (a question sent, a
 * chat opened) goes to the end.
 */
export function ChatScroller({
  className,
  pinKey,
  busy,
  children,
}: {
  className: string;
  pinKey: string;
  busy: boolean;
  children: ReactNode;
}): ReactElement {
  const { classes } = useStyles();
  const { t } = useTranslation("agentChat");
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [behind, setBehind] = useState(false);
  useLayoutEffect(() => {
    follow.current = true;
    setBehind(false);
    const scroller = scrollRef.current;
    scroller?.scrollTo({ top: scroller.scrollHeight });
  }, [pinKey]);
  useEffect(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!scroller || !content) {
      return;
    }
    const observer = new ResizeObserver(() => {
      if (follow.current) {
        scroller.scrollTo({ top: scroller.scrollHeight });
      }
    });
    observer.observe(content);
    return () => {
      observer.disconnect();
    };
  }, []);
  return (
    <div className={classes.scrollerRoot}>
      <div
        ref={scrollRef}
        className={className}
        role="log"
        aria-live="polite"
        aria-busy={busy}
        onScroll={(event) => {
          const near = isNearBottom(event.currentTarget);
          follow.current = near;
          setBehind(!near);
        }}
      >
        <Stack ref={contentRef} gap={1.5}>
          {children}
        </Stack>
      </div>
      {behind && (
        <Tooltip title={t("jumpToLatest")}>
          <IconButton
            size="small"
            aria-label={t("jumpToLatest")}
            className={classes.jump}
            onClick={() => {
              follow.current = true;
              const scroller = scrollRef.current;
              const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
              scroller?.scrollTo({
                top: scroller.scrollHeight,
                behavior: reduce ? "auto" : "smooth",
              });
            }}
          >
            <KeyboardArrowDownIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      )}
    </div>
  );
}

/** Each question with the messages answering it, as index ranges; anything before the first too. */
function turns(history: ChatMessage[]): { start: number; end: number }[] {
  if (history.length === 0) {
    return [];
  }
  const starts = history.flatMap((message, i) => (i > 0 && isQuestion(message) ? [i] : []));
  return [0, ...starts].map((start, k, all) => ({
    start,
    end: (all[k + 1] ?? history.length) - 1,
  }));
}

export function ChatHistory({
  history,
  components,
  usage,
  running,
  versions,
  onAskAgain,
  onShowVersion,
}: {
  history: ChatMessage[];
  components: Components;
  usage: Record<number, Usage>;
  /** The agent is answering the last question */
  running: boolean;
  /** By turn: how many versions it has and which one shows */
  versions: readonly { count: number; shown: number }[];
  /** Ask the question of a turn again, edited or not, as a new version of it */
  onAskAgain: (turn: number, text: string) => void;
  onShowVersion: (turn: number, version: number) => void;
}): ReactElement[] {
  const { classes, cx } = useStyles();
  const { t } = useTranslation("agentChat");
  /** The question being edited, by its turn */
  const [edit, setEdit] = useState<{ turn: number; text: string } | undefined>();
  /** An image the user attached, shown full size */
  const [zoomed, setZoomed] = useState<string | undefined>();
  const results = new Map<string, ToolResult>();
  for (const message of history) {
    if (message.role === "tool") {
      results.set(message.tool_call_id, message);
    }
  }
  const zoomDialog = (
    <Dialog
      key="zoomed"
      open={zoomed != undefined}
      maxWidth="lg"
      onClose={() => {
        setZoomed(undefined);
      }}
    >
      <img src={zoomed} alt="" className={classes.zoomed} />
    </Dialog>
  );
  const rendered = turns(history).map(({ start, end }, k) => {
    const messages = history.slice(start, end + 1);
    const question = messages[0]?.role === "user" ? messages[0].content : undefined;
    const version = versions[k];
    const active = running && end === history.length - 1;
    // The answer's text, without tool steps: what a copy is for.
    const texts = messages.filter(
      (message): message is ChatMessage & { role: "assistant"; content: string } =>
        message.role === "assistant" &&
        message.content != undefined &&
        message.content.trim() !== "",
    );
    const answer = texts.map((message) => message.content.trim()).join("\n\n");
    const answeredAt = texts.at(-1)?.at;
    const used = usage[start];
    const usageText = used == undefined ? undefined : formatUsage(used, t);
    const hint = [
      ...(answeredAt != undefined ? [t("answeredAt", { time: formatTime(answeredAt) })] : []),
      ...(usageText != undefined ? [usageText.full] : []),
    ].join(" · ");
    const [first, ...rest] = messages;
    // Images the user attached come right after the question, and show with it.
    const attached = rest[0]?.role === "user" && isQuestion(first) ? 1 : 0;
    return (
      <Stack key={start} gap={1.5} className={classes.turn}>
        {typeof question === "string"
          ? renderQuestion(k, question, first?.at)
          : first != undefined && renderMessage(first, start, { streaming: false })}
        {rest
          .slice(0, attached)
          .flatMap((message, j) => renderMessage(message, start + 1 + j, { streaming: false }))}
        <WorkSummary messages={messages} results={results} active={active} />
        {rest.slice(attached).flatMap((message, j) => {
          const i = start + 1 + attached + j;
          return renderMessage(message, i, { streaming: active && i === history.length - 1 });
        })}
        {!active && (answer !== "" || typeof question === "string") && (
          // The latest answer's actions always show; older ones on hover, so they stay out of the way.
          <div
            data-answer-actions
            className={cx(classes.actions, end === history.length - 1 && classes.actionsShown)}
          >
            {answer !== "" && <CopyButton label={t("copyAnswer")} text={() => answer} />}
            {typeof question === "string" && (
              <Tooltip title={t("retry")}>
                <span>
                  <IconButton
                    size="small"
                    aria-label={t("retry")}
                    disabled={running}
                    onClick={() => {
                      onAskAgain(k, question);
                    }}
                  >
                    <ReplayIcon className={classes.actionIcon} />
                  </IconButton>
                </span>
              </Tooltip>
            )}
            {version != undefined && version.count > 1 && (
              <div className={classes.versions}>
                <IconButton
                  size="small"
                  aria-label={t("previousVersion")}
                  disabled={running || version.shown === 0}
                  onClick={() => {
                    onShowVersion(k, version.shown - 1);
                  }}
                >
                  <ChevronLeftIcon className={classes.actionIcon} />
                </IconButton>
                {t("versionOf", { version: version.shown + 1, count: version.count })}
                <IconButton
                  size="small"
                  aria-label={t("nextVersion")}
                  disabled={running || version.shown === version.count - 1}
                  onClick={() => {
                    onShowVersion(k, version.shown + 1);
                  }}
                >
                  <ChevronRightIcon className={classes.actionIcon} />
                </IconButton>
              </div>
            )}
            {usageText != undefined && (
              <Tooltip title={hint}>
                <Typography variant="caption" className={classes.usage}>
                  {usageText.short}
                </Typography>
              </Tooltip>
            )}
          </div>
        )}
      </Stack>
    );
  });
  return [...rendered, zoomDialog];

  /** A question, which can be edited into a new version of it */
  function renderQuestion(turn: number, text: string, at: number | undefined): ReactElement {
    if (edit?.turn === turn) {
      const save = () => {
        // Kept open while an answer runs, so Enter doesn't drop the edit.
        if (!running && edit.text.trim() !== "") {
          setEdit(undefined);
          onAskAgain(turn, edit.text);
        }
      };
      return (
        <Stack key="question" className={classes.editor}>
          <TextField
            multiline
            autoFocus
            size="small"
            maxRows={12}
            value={edit.text}
            aria-label={t("editQuestion")}
            onChange={(event) => {
              setEdit({ turn, text: event.target.value });
            }}
            onFocus={(event) => {
              // The cursor at the end, where an edit usually goes
              const end = event.target.value.length;
              event.target.setSelectionRange(end, end);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                save();
              } else if (event.key === "Escape") {
                event.stopPropagation();
                setEdit(undefined);
              }
            }}
          />
          <Stack direction="row" justifyContent="flex-end" gap={0.5}>
            <Button
              size="small"
              color="inherit"
              onClick={() => {
                setEdit(undefined);
              }}
            >
              {t("cancel")}
            </Button>
            <Button
              size="small"
              variant="contained"
              disabled={running || edit.text.trim() === ""}
              onClick={save}
            >
              {t("send")}
            </Button>
          </Stack>
        </Stack>
      );
    }
    return (
      <div key="question" className={classes.question}>
        <Tooltip
          placement="left"
          enterDelay={400}
          title={at == undefined ? "" : t("sentAt", { time: formatTime(at) })}
        >
          <div className={classes.user}>{text}</div>
        </Tooltip>
        {/* Takes no space: it floats over the question's bottom edge on hover or focus. */}
        <div data-question-actions className={cx(classes.actions, classes.questionActions)}>
          <CopyButton label={t("copyQuestion")} text={() => text} />
          {!running && (
            <Tooltip title={t("editQuestion")}>
              <IconButton
                size="small"
                aria-label={t("editQuestion")}
                onClick={() => {
                  setEdit({ turn, text });
                }}
              >
                <EditOutlinedIcon className={classes.actionIcon} />
              </IconButton>
            </Tooltip>
          )}
        </div>
      </div>
    );
  }

  function renderMessage(
    message: ChatMessage,
    i: number,
    { streaming }: { streaming: boolean },
  ): ReactElement[] {
    switch (message.role) {
      case "user":
        if (typeof message.content !== "string" && isQuestion(history[i - 1])) {
          return [
            <div key={i} className={classes.attachments}>
              {message.content.flatMap((part, j) =>
                part.type === "image_url"
                  ? [
                      <ButtonBase
                        key={j}
                        className={classes.thumbnail}
                        aria-label={t("showImage")}
                        onClick={() => {
                          setZoomed(part.image_url.url);
                        }}
                      >
                        <img src={part.image_url.url} alt="" />
                      </ButtonBase>,
                    ]
                  : [],
              )}
            </div>,
          ];
        }
        if (typeof message.content !== "string") {
          // Screenshots the agent took, shown so the user sees what the model saw, and clips.
          return message.content.flatMap((part, j) =>
            part.type === "image_url"
              ? [
                  <img
                    key={`${i}-${j}`}
                    src={part.image_url.url}
                    alt=""
                    className={classes.screenshot}
                  />,
                ]
              : part.type === "video"
                ? [<Clip key={`${i}-${j}`} video={part.video} />]
                : [],
          );
        }
        return [
          <Tooltip
            key={i}
            placement="left"
            enterDelay={400}
            title={message.at == undefined ? "" : t("sentAt", { time: formatTime(message.at) })}
          >
            <div className={classes.user}>{message.content}</div>
          </Tooltip>,
        ];
      case "assistant":
        return message.content != undefined && message.content.trim() !== ""
          ? [
              <AnswerText
                key={i}
                content={message.content}
                components={components}
                streaming={streaming && message.tool_calls == undefined}
              />,
            ]
          : [];
      default:
        return [];
    }
  }
}
