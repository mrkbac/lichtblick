// SPDX-License-Identifier: MPL-2.0

import AddPhotoAlternateOutlinedIcon from "@mui/icons-material/AddPhotoAlternateOutlined";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import BookmarkAddOutlinedIcon from "@mui/icons-material/BookmarkAddOutlined";
import CloseIcon from "@mui/icons-material/Close";
import MicIcon from "@mui/icons-material/Mic";
import MicNoneOutlinedIcon from "@mui/icons-material/MicNoneOutlined";
import StopIcon from "@mui/icons-material/Stop";
import { ButtonBase, IconButton, InputBase, Tooltip, Typography } from "@mui/material";
import { useForkRef } from "@mui/material/utils";
import { useSnackbar } from "notistack";
import {
  Dispatch,
  ReactElement,
  Ref,
  SetStateAction,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { makeStyles } from "tss-react/mui";

import { APP_SHORTCUTS } from "@lichtblick/suite-base/components/KeyboardShortcuts/appShortcuts";
import { shortcutLabel } from "@lichtblick/suite-base/util/keyboardShortcuts";

import { ContextMeter } from "./ContextMeter";
import {
  applySuggestion,
  Suggestion,
  SuggestionList,
  suggestQuery,
  useSuggestions,
} from "./Suggestions";

/** Big enough to read a screenshot, small enough to keep requests and saved chats light. */
const MAX_IMAGE_SIDE = 1568;
/** Images per question; more makes requests slow and costly. */
const MAX_IMAGES = 10;
/** Files larger than this are refused before decoding, which happens at full size. */
const MAX_IMAGE_BYTES = 30e6;

const useStyles = makeStyles()((theme) => ({
  footer: {
    position: "relative",
    padding: theme.spacing(0.75, 1),
    borderTop: `1px solid ${theme.palette.divider}`,
  },
  box: {
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: theme.shape.borderRadius,
    backgroundColor: theme.palette.background.paper,
    "&:focus-within": { borderColor: theme.palette.primary.main },
  },
  dragging: { borderColor: theme.palette.primary.main, borderStyle: "dashed" },
  // One row: the text grows upwards, the buttons stay on its last line.
  input: { flex: 1, padding: theme.spacing(0.5, 0.75), fontSize: theme.typography.body2.fontSize },
  row: { display: "flex", alignItems: "flex-end", gap: 2, padding: theme.spacing(0.25, 0.5) },
  images: {
    display: "flex",
    flexWrap: "wrap",
    gap: theme.spacing(0.75),
    padding: theme.spacing(1),
  },
  thumb: {
    position: "relative",
    width: 56,
    height: 56,
    borderRadius: theme.shape.borderRadius,
    overflow: "hidden",
    border: `1px solid ${theme.palette.divider}`,
    "& img": { width: "100%", height: "100%", objectFit: "cover", display: "block" },
  },
  remove: {
    position: "absolute",
    top: 2,
    right: 2,
    padding: 1,
    backgroundColor: theme.palette.background.paper,
    "&:hover": { backgroundColor: theme.palette.background.paper },
  },
  removeIcon: { fontSize: 12 },
  listening: { color: theme.palette.error.main },
  queued: {
    display: "flex",
    alignItems: "center",
    gap: theme.spacing(0.5),
    padding: theme.spacing(0.25, 0.5, 0.25, 1),
    marginBottom: theme.spacing(0.5),
    borderRadius: theme.shape.borderRadius,
    backgroundColor: theme.palette.action.hover,
  },
  queuedText: { flex: 1, minWidth: 0, justifyContent: "flex-start", textAlign: "start" },
}));

/** ↑ in an empty box brings back the last question; anything else keeps the box as it is. */
export function recall(draft: string, lastQuestion: string | undefined): string | undefined {
  return draft === "" && lastQuestion != undefined && lastQuestion !== ""
    ? lastQuestion
    : undefined;
}

/** ↓ right after ↑ (the box still holds the recalled question, caret at its end) empties it again. */
export function unrecall(
  draft: string,
  lastQuestion: string | undefined,
  caret: number | null,
): boolean {
  return caret === draft.length && draft !== "" && draft === lastQuestion;
}

/** A JPEG data URL of an image file, scaled down to MAX_IMAGE_SIDE. */
async function readImage(file: File): Promise<string> {
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error(`${file.name} is too large`);
  }
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d");
  if (context) {
    // JPEG has no transparency: put see-through parts on white, not black.
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  }
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.85);
}

/** The Web Speech API; Chrome, Edge and Safari have it, prefixed. Not in TypeScript's DOM types. */
type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onend: () => void;
  onerror: (event: { error: string }) => void;
  start: () => void;
  stop: () => void;
  /** Stops without a last result */
  abort: () => void;
};
type RecognitionWindow = {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};
const SpeechRecognition =
  typeof window === "undefined"
    ? undefined
    : ((window as RecognitionWindow).SpeechRecognition ??
      (window as RecognitionWindow).webkitSpeechRecognition);

/** Dictation into the box: what is said goes after what is typed, live as it is recognized. */
function useDictation(
  draft: string,
  onDraftChange: (draft: string) => void,
  onError: (error: string) => void,
) {
  const [recognition, setRecognition] = useState<Recognition | undefined>();
  useEffect(() => () => recognition?.abort(), [recognition]);
  if (SpeechRecognition == undefined) {
    return undefined;
  }
  return {
    listening: recognition != undefined,
    /** For a send: what is said after it must not land in the emptied box */
    cancel: () => {
      recognition?.abort();
      setRecognition(undefined);
    },
    toggle: () => {
      if (recognition) {
        recognition.stop();
        return;
      }
      const started = new SpeechRecognition();
      started.lang = navigator.language;
      started.interimResults = true;
      started.continuous = true;
      const typed = draft.trimEnd();
      started.onresult = (event) => {
        const said = Array.from(event.results, (result) => result[0]?.transcript ?? "").join("");
        onDraftChange([typed, said.trim()].filter((part) => part !== "").join(" "));
      };
      started.onerror = (event) => {
        // Silence and a stop are no failures.
        if (event.error !== "no-speech" && event.error !== "aborted") {
          onError(event.error);
        }
      };
      started.onend = () => {
        setRecognition(undefined);
      };
      started.start();
      setRecognition(started);
    },
  };
}

/**
 * The question box under the chat: send or stop, attach images, dictate, see how full the context
 * is, and save a question for later chats.
 */
export function Composer({
  draft,
  onDraftChange,
  onSend,
  onStop,
  queued,
  onQueue,
  onRemoveQueued,
  onSendNow,
  canSend,
  prompts,
  onSavePrompt,
  onDeletePrompt,
  inputRef,
  lastQuestion,
  images,
  onImagesChange,
  context,
  onNewChat,
}: {
  draft: string;
  onDraftChange: (draft: string) => void;
  onSend: (text: string) => void;
  /** Set while the agent answers: then the send button stops it */
  onStop: (() => void) | undefined;
  /** Questions asked while the agent answers, sent after it */
  queued: readonly string[];
  onQueue: (text: string) => void;
  onRemoveQueued: (index: number) => void;
  /** Send at once, stopping a running answer */
  onSendNow: (text: string) => void;
  /** A model or server is ready to answer */
  canSend: boolean;
  /** The saved questions, so a saved one offers no save button */
  prompts: readonly string[];
  onSavePrompt: (prompt: string) => void;
  onDeletePrompt: (prompt: string) => void;
  inputRef: Ref<HTMLTextAreaElement>;
  /** What ↑ in the empty box brings back */
  lastQuestion: string | undefined;
  /** Images to send with the question, as data URLs */
  images: readonly string[];
  /** Unset when the model takes no images: then none can be attached */
  onImagesChange: Dispatch<SetStateAction<string[]>> | undefined;
  /** Tokens the chat fills of the model's context; unset when unknown */
  context: { used: number; limit: number } | undefined;
  onNewChat: () => void;
}): ReactElement {
  const { t } = useTranslation("agentChat");
  const { classes, cx } = useStyles();
  const [dragging, setDragging] = useState(false);
  const { enqueueSnackbar } = useSnackbar();
  const dictation = useDictation(draft, onDraftChange, (error) => {
    enqueueSnackbar(t("dictationFailed", { error }), { variant: "warning" });
  });
  const text = draft.trim();

  // "/" and "@" lists, by where the caret is.
  const ownInputRef = useRef<HTMLTextAreaElement>(null);
  const forkedInputRef = useForkRef(inputRef, ownInputRef);
  const [caret, setCaret] = useState(0);
  const query = suggestQuery(draft, caret);
  const [dismissed, setDismissed] = useState<string | undefined>();
  const queryKey = query && `${query.trigger}${query.start}`;
  const items = useSuggestions(queryKey === dismissed ? undefined : query, prompts);
  const [active, setActive] = useState(0);
  const listId = useId();
  const shownActive = Math.min(active, items.length - 1);
  const pick = (item: Suggestion) => {
    if (query == undefined) {
      return;
    }
    const next = applySuggestion(draft, caret, query, item);
    onDraftChange(next.draft);
    setCaret(next.caret);
    setActive(0);
    // Put the caret after the insertion once the new text is in.
    requestAnimationFrame(() => {
      ownInputRef.current?.setSelectionRange(next.caret, next.caret);
    });
  };
  const trackCaret = (target: HTMLTextAreaElement | HTMLInputElement) => {
    setCaret(target.selectionStart ?? target.value.length);
  };

  const running = onStop != undefined;
  /** While the agent answers, a question waits for it, or with `now` interrupts it */
  const send = ({ now = false } = {}) => {
    dictation?.cancel();
    if (!running) {
      onSend(draft);
    } else if (text !== "") {
      if (now) {
        onSendNow(draft);
        onDraftChange("");
      } else {
        onQueue(draft);
      }
    }
  };
  /** Back into the box, to edit it */
  const pullBack = (index: number) => {
    onDraftChange(queued[index] ?? "");
    onRemoveQueued(index);
  };

  const attach = (files: Iterable<File>) => {
    const picked = [...files].filter((file) => file.type.startsWith("image/"));
    if (onImagesChange == undefined || picked.length === 0) {
      return false;
    }
    void Promise.allSettled(picked.map(readImage)).then((results) => {
      const read = results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      const failed = results.length - read.length;
      if (failed > 0) {
        enqueueSnackbar(t("imageFailed", { count: failed }), { variant: "warning" });
      }
      onImagesChange((current) => [...current, ...read].slice(0, MAX_IMAGES));
      if (images.length + read.length > MAX_IMAGES) {
        enqueueSnackbar(t("tooManyImages", { count: MAX_IMAGES }), { variant: "warning" });
      }
    });
    return true;
  };

  return (
    <div className={classes.footer}>
      {query && items.length > 0 && (
        <SuggestionList
          id={listId}
          trigger={query.trigger}
          items={items}
          active={shownActive}
          onPick={pick}
          onDelete={(item) => {
            onDeletePrompt(item.insert);
          }}
        />
      )}
      {queued.map((message, index) => (
        <div key={index} className={classes.queued}>
          <Tooltip title={t("editQueued")}>
            <ButtonBase
              className={classes.queuedText}
              onClick={() => {
                pullBack(index);
              }}
            >
              <Typography variant="body2" noWrap>
                {message}
              </Typography>
            </ButtonBase>
          </Tooltip>
          <Tooltip title={t("sendNow")}>
            <IconButton
              size="small"
              aria-label={t("sendNow")}
              disabled={!canSend}
              onClick={() => {
                onRemoveQueued(index);
                onSendNow(message);
              }}
            >
              <ArrowUpwardIcon fontSize="inherit" />
            </IconButton>
          </Tooltip>
          <Tooltip title={t("removeQueued")}>
            <IconButton
              size="small"
              aria-label={t("removeQueued")}
              onClick={() => {
                onRemoveQueued(index);
              }}
            >
              <CloseIcon fontSize="inherit" />
            </IconButton>
          </Tooltip>
        </div>
      ))}
      <div
        className={cx(classes.box, { [classes.dragging]: dragging })}
        onDragOver={(event) => {
          if (onImagesChange && event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={() => {
          setDragging(false);
        }}
        onDrop={(event) => {
          setDragging(false);
          if (attach(event.dataTransfer.files)) {
            event.preventDefault();
            // Handled: the document's drop listener would call an image an unsupported file.
            event.stopPropagation();
          }
        }}
      >
        {images.length > 0 && (
          <div className={classes.images}>
            {images.map((image, i) => (
              <div key={i} className={classes.thumb}>
                <img src={image} alt={t("attachedImage")} />
                <IconButton
                  size="small"
                  className={classes.remove}
                  aria-label={t("removeImage")}
                  onClick={() => {
                    onImagesChange?.((current) => current.filter((_, j) => j !== i));
                  }}
                >
                  <CloseIcon className={classes.removeIcon} />
                </IconButton>
              </div>
            ))}
          </div>
        )}
        <div className={classes.row}>
          {onImagesChange && (
            <Tooltip title={t("attachImage")}>
              <IconButton size="small" component="label" aria-label={t("attachImage")}>
                <AddPhotoAlternateOutlinedIcon fontSize="small" />
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  hidden
                  onChange={(event) => {
                    attach(event.target.files ?? []);
                    event.target.value = "";
                  }}
                />
              </IconButton>
            </Tooltip>
          )}
          <InputBase
            multiline
            maxRows={8}
            className={classes.input}
            placeholder={t("placeholder", {
              shortcut: shortcutLabel(APP_SHORTCUTS, "app.focusAgent"),
            })}
            inputRef={forkedInputRef}
            value={draft}
            onChange={(event) => {
              onDraftChange(event.target.value);
              trackCaret(event.target);
              setActive(0);
              // An Esc keeps the list closed until the caret leaves that "/" or "@".
              const caretNow = event.target.selectionStart ?? event.target.value.length;
              if (suggestQuery(event.target.value, caretNow) == undefined) {
                setDismissed(undefined);
              }
            }}
            onSelect={(event) => {
              trackCaret(event.target as HTMLTextAreaElement);
            }}
            inputProps={{
              role: "combobox",
              "aria-expanded": items.length > 0,
              "aria-controls": items.length > 0 ? listId : undefined,
              "aria-activedescendant": items.length > 0 ? `${listId}-${shownActive}` : undefined,
            }}
            onPaste={(event) => {
              // Office apps copy text with a picture of it: then the text is what is meant.
              if (
                !event.clipboardData.types.includes("text/plain") &&
                attach(event.clipboardData.files)
              ) {
                event.preventDefault();
              }
            }}
            onKeyDown={(event) => {
              if (items.length > 0) {
                const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
                if (move != undefined) {
                  event.preventDefault();
                  setActive((shownActive + move + items.length) % items.length);
                  return;
                }
                if (event.key === "Enter" || event.key === "Tab") {
                  event.preventDefault();
                  pick(items[shownActive]!);
                  return;
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  setDismissed(queryKey);
                  return;
                }
              }
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                // Cmd/Ctrl+Enter interrupts the answer for it; Enter asks it after.
                send({ now: event.metaKey || event.ctrlKey });
              } else if (event.key === "ArrowUp" && draft === "" && queued.length > 0) {
                event.preventDefault();
                pullBack(queued.length - 1);
              } else if (event.key === "ArrowUp") {
                const recalled = recall(draft, lastQuestion);
                if (recalled != undefined) {
                  event.preventDefault();
                  onDraftChange(recalled);
                }
              } else if (
                event.key === "ArrowDown" &&
                unrecall(draft, lastQuestion, event.currentTarget.selectionStart)
              ) {
                event.preventDefault();
                onDraftChange("");
              }
            }}
          />
          {context && context.used > 0 && context.limit > 0 && (
            <ContextMeter used={context.used} limit={context.limit} onNewChat={onNewChat} />
          )}
          {dictation && (
            <Tooltip title={dictation.listening ? t("stopDictation") : t("dictate")}>
              <IconButton
                size="small"
                aria-label={dictation.listening ? t("stopDictation") : t("dictate")}
                aria-pressed={dictation.listening}
                className={cx({ [classes.listening]: dictation.listening })}
                onClick={dictation.toggle}
              >
                {dictation.listening ? (
                  <MicIcon fontSize="small" />
                ) : (
                  <MicNoneOutlinedIcon fontSize="small" />
                )}
              </IconButton>
            </Tooltip>
          )}
          {running ? (
            <Tooltip title={t("stop")}>
              <IconButton size="small" aria-label={t("stop")} onClick={onStop}>
                <StopIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          ) : (
            text !== "" &&
            !prompts.includes(text) &&
            items.length === 0 && (
              <Tooltip title={t("savePrompt")}>
                <IconButton
                  size="small"
                  aria-label={t("savePrompt")}
                  onClick={() => {
                    onSavePrompt(text);
                  }}
                >
                  <BookmarkAddOutlinedIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )
          )}
          <IconButton
            size="small"
            color="primary"
            aria-label={running ? t("queue") : t("send")}
            disabled={text === "" || !canSend}
            onClick={() => {
              send();
            }}
          >
            <ArrowUpwardIcon fontSize="small" />
          </IconButton>
        </div>
      </div>
    </div>
  );
}
