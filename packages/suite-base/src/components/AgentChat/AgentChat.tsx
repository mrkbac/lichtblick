// SPDX-License-Identifier: MPL-2.0

import AddCommentOutlinedIcon from "@mui/icons-material/AddCommentOutlined";
import HistoryIcon from "@mui/icons-material/History";
import UndoIcon from "@mui/icons-material/Undo";
import {
  Alert,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { makeStyles } from "tss-react/mui";

import { useLatest } from "@lichtblick/hooks";
import Logger from "@lichtblick/log";
import {
  MessagePipelineContext,
  useMessagePipeline,
  useMessagePipelineGetter,
} from "@lichtblick/suite-base/components/MessagePipeline";
import Stack from "@lichtblick/suite-base/components/Stack";
import { useCurrentLayoutActions } from "@lichtblick/suite-base/context/CurrentLayoutContext";
import { LayoutData } from "@lichtblick/suite-base/context/CurrentLayoutContext/actions";
import { useAppConfigurationValue } from "@lichtblick/suite-base/hooks/useAppConfigurationValue";
import { HISTORY_LIMIT } from "@lichtblick/suite-base/providers/CurrentLayoutProvider/layoutHistory";
import { randomUUID } from "@lichtblick/suite-base/util/randomUUID";

import { InstructionsIndicator, useAgentInstructions } from "./AgentSettings";
import { ApprovalCard, useApprovedTools } from "./Approval";
import { ChatHistory, ChatScroller, useMarkdownComponents } from "./ChatHistory";
import { ChatMenu } from "./ChatMenu";
import { Composer } from "./Composer";
import { EndpointEditor } from "./EndpointEditor";
import { LoginForm } from "./LoginForm";
import { ModelPicker } from "./ModelPicker";
import { SavedChats } from "./SavedChats";
import { answerFinished, useAgentStatus } from "./agentStatus";
import {
  addVersion,
  appendTurn,
  chatTitle,
  saveChat,
  SavedChat,
  shownMessages,
  shownTurns,
  showVersion,
  Thread,
  threadFrom,
  updateLastTurn,
} from "./chatStore";
import { debugInfo } from "./debugInfo";
import { Endpoint, isLocalEndpoint, parseEndpoints } from "./endpoints";
import { addUsage, AuthError, ChatMessage, isQuestion, runOpenRouter } from "./openrouter";
import { emptyQueue, interrupt, takeNext } from "./queue";
import {
  ENDPOINT_SETTING,
  ENDPOINTS_SETTING,
  KEY_SETTING,
  NOTIFY_SETTING,
  parsePrompts,
  PROMPTS_SETTING,
  ZDR_SETTING,
} from "./settingKeys";
import { useAgentModel } from "./useAgentModel";
import { useAgentTools } from "./useAgentTools";
import {
  cancelWatch,
  clearWatches,
  describeWatch,
  stopAgent,
  useWatchRunner,
  useWatches,
} from "./watch";
import { createWatchTools } from "./watchTools";

const log = Logger.getLogger(__filename);

const selectPlayerId = (ctx: MessagePipelineContext) => ctx.playerState.playerId;
const selectSourceName = (ctx: MessagePipelineContext) => ctx.playerState.name;

const useStyles = makeStyles()((theme) => ({
  root: { height: "100%", minHeight: 0 },
  header: {
    padding: theme.spacing(0.5, 0.5, 0.5, 1.5),
    borderBottom: `1px solid ${theme.palette.divider}`,
  },
  messages: { flex: 1, overflowY: "auto", padding: theme.spacing(1.5), minHeight: 0 },
  step: {
    display: "flex",
    alignItems: "center",
    gap: theme.spacing(0.75),
    minWidth: 0,
    color: theme.palette.text.secondary,
    fontSize: theme.typography.caption.fontSize,
    "& > span": { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  },
  undo: { alignSelf: "flex-start" },
  stepIcon: { fontSize: 14, flex: "none" },
  chip: { alignSelf: "flex-start", maxWidth: "100%" },
}));

/** The agent's watches: their own component, since a fast topic changes them every frame. */
function WatchChips(): ReactElement | undefined {
  const { classes } = useStyles();
  const { t } = useTranslation("agentChat");
  const watches = useWatches((state) => state.watches);
  if (watches.length === 0) {
    return undefined;
  }
  return (
    <Stack direction="row" flexWrap="wrap" gap={0.5} paddingX={1.5} paddingTop={0.5}>
      {watches.map((watch) => (
        <Chip
          key={watch.id}
          size="small"
          variant="outlined"
          color={watch.pending ? "warning" : "default"}
          className={classes.chip}
          label={`#${watch.id} ${describeWatch(watch)}`}
          title={[
            watch.repeat
              ? t("watchRepeat", { seconds: watch.cooldownS, count: watch.fired })
              : t("watchOnce"),
            watch.pending ? t("watchMatches", { count: watch.pending.count }) : "",
            watch.instruction,
          ]
            .filter(Boolean)
            .join("\n")}
          onDelete={() => {
            cancelWatch(watch.id);
          }}
        />
      ))}
    </Stack>
  );
}

export default function AgentChat(): ReactElement {
  const { t } = useTranslation("agentChat");
  const { classes } = useStyles();
  const [apiKey, setApiKey] = useAppConfigurationValue<string>(KEY_SETTING);
  const [endpointsJson] = useAppConfigurationValue<string>(ENDPOINTS_SETTING);
  const endpoints = useMemo(() => parseEndpoints(endpointsJson), [endpointsJson]);
  const [promptsJson, setPromptsJson] = useAppConfigurationValue<string>(PROMPTS_SETTING);
  const prompts = useMemo(() => parsePrompts(promptsJson), [promptsJson]);
  const instructions = useAgentInstructions();
  const [notify = false] = useAppConfigurationValue<boolean>(NOTIFY_SETTING);
  const savePrompts = (next: string[]) => {
    void setPromptsJson(JSON.stringify(next));
  };
  const [endpointId, setEndpointId] = useAppConfigurationValue<string>(ENDPOINT_SETTING);
  // For accounts that allow only providers keeping no data: other models would fail every request.
  const [zdrOnly = false, setZdrOnly] = useAppConfigurationValue<boolean>(ZDR_SETTING);
  /** The servers usable now: only ones on this machine while no data may be retained */
  const usableEndpoints = useMemo(
    () => (zdrOnly ? endpoints.filter(isLocalEndpoint) : endpoints),
    [endpoints, zdrOnly],
  );
  /** The user's own server in use instead of OpenRouter */
  const endpoint = usableEndpoints.find((candidate) => candidate.id === endpointId);
  /** The server form, open on a server or on a new one ("new") */
  const [editing, setEditing] = useState<Endpoint | "new" | undefined>();
  const [logoutReason, setLogoutReason] = useState<string | undefined>();
  const { allModels, model, setModel, credit, checkCredit, modelsError, reloadModels } =
    useAgentModel();
  const vision = endpoint ? endpoint.vision : (model?.vision ?? false);
  // A server says its context only when the user set it in its settings.
  const contextLimit = endpoint ? endpoint.contextTokens : model?.contextLength;
  const layoutActions = useCurrentLayoutActions();
  const agentTools = useAgentTools({ vision });
  const getPipeline = useMessagePipelineGetter();
  const notifyRef = useLatest(notify);
  // Only the in-app chat can be woken by a watch, so browser agents (WebMCP) don't get these.
  const allTools = useMemo(
    () => [...agentTools, ...createWatchTools(getPipeline, () => notifyRef.current)],
    [agentTools, getPipeline, notifyRef],
  );
  // The layout before the agent's first change in the latest answer, to undo it all. Kept as data,
  // not a step number: the history drops its oldest steps, which shifts the numbers.
  const [undoTo, setUndoTo] = useState<LayoutData | undefined>();
  const undoToRef = useRef<LayoutData | undefined>(undefined);
  const changesRef = useRef(0);
  const onApproved = useCallback(() => {
    // Undo goes back through the layout history, which keeps HISTORY_LIMIT steps. A change can
    // take two (open_in_panel adds a panel, then fills it), so stop before the first falls out.
    if (++changesRef.current > HISTORY_LIMIT / 2) {
      throw new Error(
        "That's as many changes as one answer can make and still undo. Stop here, say what is left, and the user can ask to continue.",
      );
    }
    if (undoToRef.current == undefined) {
      undoToRef.current = layoutActions.getCurrentLayoutState().selectedLayout?.data;
      setUndoTo(undoToRef.current);
    }
  }, [layoutActions]);
  // Re-render as the history changes, so the button goes once the step falls out of it. That also
  // covers a miss: a change within COALESCE_MS of an edit to the same thing replaces its step
  // instead of adding one, and then there is no step to go back to and no button.
  const layoutHistory = useSyncExternalStore(
    layoutActions.subscribeLayoutHistory,
    layoutActions.getLayoutHistory,
  );
  // Only once something changed: a change that failed leaves the layout as it was.
  const canUndo =
    undoTo != undefined &&
    layoutHistory.entries[layoutHistory.index]?.data !== undoTo &&
    layoutHistory.entries.some((entry) => entry.data === undoTo);
  const { tools, pending } = useApprovedTools(allTools, onApproved);

  // Every question with its versions. A ref too, so a running answer adds to the latest.
  const [thread, setThread] = useState<Thread | undefined>();
  const threadRef = useRef(thread);
  const changeThread = useCallback((next: Thread | undefined) => {
    threadRef.current = next;
    setThread(next);
  }, []);
  // The versions shown, with what each answer used by its question's index
  const { messages: history, usage } = useMemo(() => shownMessages(thread), [thread]);
  /** Where this chat is saved; set with its first question */
  const [chatId, setChatId] = useState<string | undefined>();
  // Set together with chatId, so a delete finishing before the next render sees the chat open now.
  const chatIdRef = useRef(chatId);
  const [showChats, setShowChats] = useState(false);
  const sourceName = useMessagePipeline(selectSourceName);
  const [draft, setDraft] = useState("");
  /** Images attached to the next question, as data URLs */
  const [images, setImages] = useState<string[]>([]);
  const [error, setError] = useState<string | undefined>();
  /** The last run stopped at its round limit and can go on. */
  const [canContinue, setCanContinue] = useState(false);
  // An error belongs to the server that gave it: debug info hides only a custom server's errors,
  // so one must not stay up, unhidden, after switching to OpenRouter.
  const serverId = endpoint?.id;
  useEffect(() => {
    setError(undefined);
    setCanContinue(false);
  }, [serverId]);
  const [abort, setAbort] = useState<AbortController | undefined>();
  const running = abort != undefined;
  /** Questions asked while the agent answers */
  const [queue, setQueue] = useState(emptyQueue);
  useEffect(() => {
    useAgentStatus.setState({ status: pending ? "waiting" : running ? "working" : "idle" });
  }, [pending, running]);
  useEffect(
    () => () => {
      useAgentStatus.setState({ status: "idle" });
    },
    [],
  );
  // Text a panel's "Ask the agent" put here: into the input, for the user to finish the question.
  const askedDraft = useAgentStatus((state) => state.draft);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (askedDraft != undefined) {
      // Added to what the user typed already, which a panel's menu must not throw away.
      setDraft((typed) => (typed.trim() === "" ? askedDraft : `${typed.trimEnd()}\n${askedDraft}`));
      useAgentStatus.setState({ draft: undefined });
      inputRef.current?.focus();
    }
  }, [askedDraft]);
  // The focus shortcut: the sidebar opens on it, so wait a frame for the box to show.
  const focusRequest = useAgentStatus((state) => state.focusRequest);
  useEffect(() => {
    if (focusRequest > 0) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [focusRequest]);

  // OpenRouter's model list error is no matter while the user's own server is in use.
  const shownError = error ?? (endpoint == undefined ? modelsError : undefined);

  // A chat is about one data source: its times and findings mean nothing for the next one.
  const playerId = useMessagePipeline(selectPlayerId);
  // Stop a running chat when the sidebar closes or the source changes.
  useEffect(() => () => abort?.abort(), [abort, playerId]);
  // The chat as last saved or opened: opening a chat must not save it again, which would move
  // it to the top and bring it back if it was just deleted.
  const savedThread = useRef<Thread | undefined>(undefined);
  // The data source a chat is about: kept from when it started, also when it's opened later.
  const chatSource = useRef<string | undefined>(undefined);
  const startChat = useCallback(
    (chat?: SavedChat) => {
      savedThread.current = chat && (chat.thread ?? threadFrom(chat.messages, chat.usage));
      chatSource.current = chat?.source;
      changeThread(savedThread.current);
      chatIdRef.current = chat?.id;
      setChatId(chat?.id);
      setError(undefined);
      setCanContinue(false);
      setUndoTo(undefined);
      setQueue(emptyQueue);
      // Watches belong to the chat that set them up, and to its data source.
      clearWatches();
    },
    [changeThread],
  );
  useEffect(() => {
    startChat();
  }, [startChat, playerId]);

  // Every chat is kept, so a new data source or a new chat loses nothing.
  useEffect(() => {
    // The messages shown are the thread's own objects, which the store keeps only once.
    // Not a streaming answer's every frame: only once its messages settle, which sets their time.
    if (chatId == undefined || thread === savedThread.current || history.at(-1)?.at == undefined) {
      return;
    }
    savedThread.current = thread;
    saveChat({
      id: chatId,
      title: chatTitle(history),
      source: chatSource.current,
      updatedAt: Date.now(),
      messages: history,
      usage,
      thread,
    }).catch((err: unknown) => {
      log.warn("Could not save the chat", err);
    });
  }, [chatId, thread, history, usage]);

  const send = useCallback(
    /** Ask `text` as a new question, or as a new version of the question at `versionOf` */
    async (
      text: string,
      { attached = [], versionOf }: { attached?: string[]; versionOf?: number } = {},
    ) => {
      // The user's own server, or OpenRouter once logged in with a model to use.
      const target =
        endpoint != undefined
          ? { endpoint, model: endpoint.model }
          : apiKey != undefined && model != undefined
            ? { apiKey, model: model.id, zdrOnly }
            : undefined;
      if (target == undefined || text.trim() === "" || running) {
        return;
      }
      const controller = new AbortController();
      setAbort(controller);
      setQueue((queued) => ({ ...queued, ended: false }));
      setError(undefined);
      setCanContinue(false);
      undoToRef.current = undefined;
      changesRef.current = 0;
      setUndoTo(undefined);
      // Not what the user is typing meanwhile, when a queued question goes out.
      setDraft((typed) => (typed.trim() === text.trim() ? "" : typed));
      if (attached.length > 0) {
        setImages([]);
      }
      setShowChats(false);
      if (chatId == undefined) {
        chatIdRef.current = randomUUID();
        setChatId(chatIdRef.current);
        chatSource.current = sourceName;
      }
      const before = threadRef.current;
      // Attached images follow the question as their own message, like the agent's screenshots.
      // A new version keeps the images attached to the question it replaces.
      const replaced = versionOf == undefined ? undefined : shownTurns(before)[versionOf]?.turn;
      const kept = replaced?.messages[1];
      const imageMessages: ChatMessage[] =
        attached.length > 0
          ? [
              {
                role: "user",
                content: attached.map((url) => ({ type: "image_url", image_url: { url } })),
                at: Date.now(),
              },
            ]
          : kept?.role === "user" && Array.isArray(kept.content)
            ? [kept]
            : [];
      const turn = {
        messages: [
          { role: "user" as const, content: text.trim(), at: Date.now() },
          ...imageMessages,
        ],
      };
      changeThread(
        versionOf == undefined || before == undefined
          ? appendTurn(before, turn)
          : addVersion(before, versionOf, turn),
      );
      const next = shownMessages(threadRef.current).messages;
      // The answer goes into the latest turn, also after a stop, but never into a chat opened since.
      const chat = chatIdRef.current;
      const answer = (change: Parameters<typeof updateLastTurn>[1]) => {
        if (chatIdRef.current === chat && threadRef.current != undefined) {
          changeThread(updateLastTurn(threadRef.current, change));
        }
      };
      const startedAt = Date.now();
      try {
        const stopped = await runOpenRouter({
          ...(target.endpoint == undefined ? { ...target, sessionId: chatIdRef.current } : target),
          vision,
          tools,
          history: next,
          instructions,
          signal: controller.signal,
          onHistory: (messages) => {
            answer((last) => ({
              ...last,
              messages: messages.slice(next.length - turn.messages.length),
            }));
          },
          onUsage: (used) => {
            answer((last) => ({ ...last, usage: addUsage(last.usage, used) }));
          },
        });
        // A Stop or a new data source ended it: the user knows, and a new chat shows no leftovers.
        if (!controller.signal.aborted) {
          answerFinished({ startedAt, notify, title: t("answerReady"), body: text.trim() });
          setError(stopped?.message);
          setCanContinue(stopped?.reason === "rounds");
          // Only an answer that ended normally sends what was queued meanwhile.
          setQueue((queued) => ({ ...queued, ended: stopped == undefined }));
        }
      } catch (err) {
        if (err instanceof AuthError) {
          // Back to the login, with the question kept for after it.
          // What it used is counted again when the question is asked after logging in.
          changeThread(before);
          // Added to what the user typed meanwhile, which must not be lost.
          setDraft((typed) => (typed.trim() === "" ? text : `${text}\n${typed}`));
          setImages((added) => [...attached, ...added]);
          setLogoutReason(err.message);
          void setApiKey(undefined);
        } else if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setAbort(undefined);
        if (endpoint == undefined && model?.free === false) {
          checkCredit();
        }
      }
    },
    [
      apiKey,
      changeThread,
      checkCredit,
      chatId,
      endpoint,
      instructions,
      model,
      notify,
      running,
      setApiKey,
      sourceName,
      t,
      tools,
      vision,
      zdrOnly,
    ],
  );

  // What send needs: the user's own server, or OpenRouter logged in with a model. A queued
  // question or a watch's wake taken without it would be dropped.
  const canSend = endpoint != undefined || (apiKey != undefined && model != undefined);
  // Once the agent is idle: a message sent now, or the queue, one question per turn.
  useEffect(() => {
    const next = running || !canSend ? undefined : takeNext(queue);
    if (next != undefined) {
      setQueue(next.rest);
      void send(next.text);
    }
  }, [canSend, queue, running, send]);
  // Stable while idle, so typing doesn't re-render every answer's markdown.
  const ask = useCallback(
    (text: string) => {
      void send(text);
    },
    [send],
  );
  // A watch that fired wakes the agent once it's idle, after anything the user queued.
  useWatchRunner({ idle: !running && canSend && takeNext(queue) == undefined, onWake: ask });
  /** Send `text` at once: stops a running answer, keeping what it said, then asks it */
  const sendNow = (text: string) => {
    setQueue((queued) => interrupt(queued, text));
    abort?.abort();
  };
  const components = useMarkdownComponents(running ? undefined : ask);

  // The context meter offers it mid-answer too: that answer must not land in the new chat.
  const newChat = () => {
    abort?.abort();
    startChat();
    setShowChats(false);
  };
  const pickEndpoint = (picked: Endpoint) => {
    void setEndpointId(picked.id);
  };
  if (editing != undefined) {
    return (
      <EndpointEditor
        editing={editing}
        onClose={() => {
          setEditing(undefined);
        }}
      />
    );
  }

  if (endpoint == undefined && apiKey == undefined) {
    return (
      <LoginForm
        reason={logoutReason}
        onKey={(key) => {
          setLogoutReason(undefined);
          void setApiKey(key);
        }}
        endpoints={usableEndpoints}
        onPickEndpoint={pickEndpoint}
        onAddEndpoint={() => {
          setEditing("new");
        }}
      />
    );
  }

  const questions = history.filter(isQuestion).length;
  // Nothing from the agent since the question yet: after a tool round its steps show the progress.
  const awaitingReply = !history
    .slice(history.findLastIndex(isQuestion))
    .some((message) => message.role === "assistant");
  const suggestions = [t("suggestionOverview"), t("suggestionFastest"), t("suggestionErrors")];
  const lastQuestion = history.findLast(isQuestion)?.content;
  // How full the context is, from the latest question's last request.
  // Integer keys enumerate in ascending order.
  const latestUsage = Object.values(usage).at(-1);
  const contextTokens = latestUsage?.contextTokens;

  return (
    <Stack className={classes.root}>
      <Stack direction="row" alignItems="center" gap={0.5} className={classes.header}>
        {(allModels.length > 0 || endpoints.length > 0) && (
          <ModelPicker
            models={allModels}
            value={model}
            credit={credit}
            onChange={(picked) => {
              setModel(picked.id);
              void setEndpointId(undefined);
            }}
            endpoints={usableEndpoints}
            endpoint={endpoint}
            onPickEndpoint={pickEndpoint}
            onEditEndpoint={setEditing}
            zdrOnly={zdrOnly}
            onToggleZdr={() => {
              void setZdrOnly(!zdrOnly);
            }}
          />
        )}
        <Tooltip title={t("newChat")}>
          <span>
            <IconButton
              size="small"
              aria-label={t("newChat")}
              disabled={running || (history.length === 0 && !showChats)}
              onClick={newChat}
            >
              <AddCommentOutlinedIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title={t("savedChats")}>
          <span>
            <IconButton
              size="small"
              aria-label={t("savedChats")}
              aria-pressed={showChats}
              color={showChats ? "primary" : "default"}
              disabled={running}
              onClick={() => {
                setShowChats(!showChats);
              }}
            >
              <HistoryIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <InstructionsIndicator />
        <ChatMenu
          history={history}
          getDebugInfo={() =>
            debugInfo({
              server: endpoint ? "custom" : "openrouter",
              model: endpoint?.model ?? model?.id,
              zdrOnly,
              error,
              history,
            })
          }
          running={running}
          credit={endpoint == undefined ? credit : undefined}
          onAddServer={() => {
            setEditing("new");
          }}
          // OpenRouter's usage page and logout mean nothing for the user's own server.
          onLogout={
            endpoint == undefined
              ? () => {
                  void setApiKey(undefined);
                }
              : undefined
          }
        />
      </Stack>
      {showChats ? (
        <Stack className={classes.messages}>
          <SavedChats
            currentId={chatId}
            onOpen={(chat) => {
              startChat(chat);
              setShowChats(false);
            }}
            onDeleted={(id) => {
              // Sending again would save the deleted chat back. The chat open now, not at the
              // click: another may have been opened while the delete ran.
              if (id == undefined || id === chatIdRef.current) {
                startChat();
              }
            }}
          />
        </Stack>
      ) : (
        <ChatScroller
          className={classes.messages}
          busy={running}
          pinKey={`${chatId ?? ""}:${questions}`}
        >
          {history.length === 0 && (
            <Stack gap={1}>
              <Typography variant="body2" color="text.secondary">
                {t("empty")}
              </Typography>
              {prompts.map((prompt, i) => (
                <Chip
                  key={`saved-${i}`}
                  label={prompt}
                  title={prompt}
                  color="primary"
                  variant="outlined"
                  size="small"
                  className={classes.chip}
                  onClick={() => void send(prompt)}
                  onDelete={() => {
                    savePrompts(prompts.filter((_, j) => j !== i));
                  }}
                />
              ))}
              {suggestions.map((suggestion) => (
                <Chip
                  key={suggestion}
                  label={suggestion}
                  variant="outlined"
                  size="small"
                  className={classes.chip}
                  onClick={() => void send(suggestion)}
                />
              ))}
            </Stack>
          )}
          <ChatHistory
            history={history}
            components={components}
            usage={usage}
            running={running}
            versions={shownTurns(thread)}
            onAskAgain={(depth, text) => void send(text, { versionOf: depth })}
            onShowVersion={(depth, shown) => {
              if (thread != undefined) {
                changeThread(showVersion(thread, depth, shown));
                // The error and changes belong to the version shown before.
                setError(undefined);
                setCanContinue(false);
                setUndoTo(undefined);
              }
            }}
          />
          {pending && <ApprovalCard pending={pending} />}
          {/* Until the reply starts arriving; then the answer shows its own progress. */}
          {running && !pending && awaitingReply && (
            <div className={classes.step} role="status">
              <CircularProgress size={12} color="inherit" className={classes.stepIcon} />
              <span>{t("thinking")}</span>
            </div>
          )}
          {!running && canUndo && (
            <Button
              size="small"
              color="inherit"
              startIcon={<UndoIcon fontSize="small" />}
              className={classes.undo}
              onClick={() => {
                const step = layoutActions
                  .getLayoutHistory()
                  .entries.findIndex((entry) => entry.data === undoTo);
                if (step >= 0) {
                  layoutActions.goToLayoutHistory(step);
                }
                setUndoTo(undefined);
              }}
            >
              {t("undoChanges")}
            </Button>
          )}
          {shownError != undefined && (
            <Alert
              severity="warning"
              variant="outlined"
              action={
                error == undefined ? (
                  <Button
                    color="inherit"
                    size="small"
                    onClick={() => {
                      reloadModels();
                    }}
                  >
                    {t("retry")}
                  </Button>
                ) : (
                  canContinue && (
                    <Button
                      color="inherit"
                      size="small"
                      onClick={() => {
                        void send(t("continue"));
                      }}
                    >
                      {t("continue")}
                    </Button>
                  )
                )
              }
            >
              {shownError}
            </Alert>
          )}
        </ChatScroller>
      )}
      <WatchChips />
      <Composer
        draft={draft}
        onDraftChange={setDraft}
        onSend={(text) => void send(text, { attached: vision ? images : [] })}
        queued={queue.messages}
        onQueue={(text) => {
          setQueue((queued) => ({ ...queued, messages: [...queued.messages, text.trim()] }));
          setDraft("");
        }}
        onRemoveQueued={(index) => {
          setQueue((queued) => ({
            ...queued,
            messages: queued.messages.filter((_, i) => i !== index),
          }));
        }}
        onSendNow={sendNow}
        onStop={
          abort
            ? () => {
                stopAgent(abort);
              }
            : undefined
        }
        canSend={canSend}
        prompts={prompts}
        onSavePrompt={(prompt) => {
          savePrompts([...prompts, prompt]);
        }}
        onDeletePrompt={(prompt) => {
          savePrompts(prompts.filter((saved) => saved !== prompt));
        }}
        inputRef={inputRef}
        lastQuestion={lastQuestion}
        images={vision ? images : []}
        onImagesChange={vision ? setImages : undefined}
        context={
          contextTokens != undefined && contextLimit != undefined
            ? { used: contextTokens, limit: contextLimit }
            : undefined
        }
        onNewChat={newChat}
      />
    </Stack>
  );
}
