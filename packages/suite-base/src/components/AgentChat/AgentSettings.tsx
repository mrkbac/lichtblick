// SPDX-License-Identifier: MPL-2.0

import AddIcon from "@mui/icons-material/Add";
import ArrowDownwardIcon from "@mui/icons-material/ArrowDownward";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import TuneIcon from "@mui/icons-material/Tune";
import {
  Autocomplete,
  Button,
  Checkbox,
  Chip,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  IconButton,
  Link,
  List,
  ListItem,
  ListItemText,
  MenuItem,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { ReactElement, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { makeStyles } from "tss-react/mui";

import Stack from "@lichtblick/suite-base/components/Stack";
import { useWorkspaceActions } from "@lichtblick/suite-base/context/Workspace/useWorkspaceActions";
import { useAppConfigurationValue } from "@lichtblick/suite-base/hooks/useAppConfigurationValue";

import { ALWAYS_LABELS, alwaysAllowedTools } from "./Approval";
import { EndpointEditor } from "./EndpointEditor";
import { Endpoint, isLocalEndpoint, parseEndpoints } from "./endpoints";
import { ACTIVITY_URL, CREDITS_URL } from "./openrouter";
import {
  ALWAYS_ALLOW_SETTING,
  ENDPOINT_SETTING,
  ENDPOINTS_SETTING,
  INSTRUCTIONS_SETTING,
  KEY_SETTING,
  NOTIFY_SETTING,
  parseStringList,
  PROMPTS_SETTING,
  ZDR_SETTING,
} from "./settingKeys";
import { useAgentModel } from "./useAgentModel";

/** The "Answer with" value for OpenRouter; servers use their id */
const OPENROUTER = "openrouter";

const PRESETS = [
  "presetBrief",
  "presetGerman",
  "presetMetric",
  "presetTables",
  "presetBeginner",
] as const;

const useStyles = makeStyles()((theme) => ({
  list: {
    alignSelf: "stretch",
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: theme.shape.borderRadius,
  },
  row: {
    "&:not(:last-of-type)": { borderBottom: `1px solid ${theme.palette.divider}` },
    "&:hover": { backgroundColor: theme.palette.action.hover },
  },
  // Room for the three buttons on the right
  questionText: { paddingRight: theme.spacing(12) },
}));

/** The instructions to send, or undefined when there are none */
export function useAgentInstructions(): string | undefined {
  const [instructions] = useAppConfigurationValue<string>(INSTRUCTIONS_SETTING);
  const trimmed = instructions?.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** `list` with the item at `from` moved to `to` */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/**
 * The agent's section in the app settings. It reads and writes the same settings as the chat, so
 * a change shows there at once.
 */
export function AgentSettings(): ReactElement {
  return (
    <Stack gap={3}>
      <InstructionsSettings />
      <AnswerSettings />
      <ServerSettings />
      <OpenRouterSettings />
      <SavedQuestions />
      <AlwaysAllowed />
      <NotifySetting />
    </Stack>
  );
}

function InstructionsSettings(): ReactElement {
  const { t } = useTranslation("agentChat");
  const [instructions = "", setInstructions] =
    useAppConfigurationValue<string>(INSTRUCTIONS_SETTING);
  const lines = instructions.split("\n");

  // A preset is a line of its own: a click adds it, a second click takes it out again.
  const togglePreset = (preset: string) => {
    const next = lines.includes(preset)
      ? lines.filter((line) => line !== preset)
      : [...lines.filter((line) => line.trim() !== ""), preset];
    void setInstructions(next.join("\n"));
  };

  return (
    <Stack gap={1}>
      <FormLabel>{t("instructionsLabel")}</FormLabel>
      <TextField
        multiline
        minRows={3}
        maxRows={10}
        fullWidth
        placeholder={t("instructionsPlaceholder")}
        value={instructions}
        onChange={(event) => void setInstructions(event.target.value)}
        slotProps={{ htmlInput: { "aria-label": t("instructionsLabel") } }}
      />
      <Stack direction="row" gap={0.5} flexWrap="wrap">
        {PRESETS.map((key) => {
          const preset = t(key);
          const on = lines.includes(preset);
          return (
            <Chip
              key={key}
              size="small"
              label={preset}
              color={on ? "primary" : "default"}
              variant={on ? "filled" : "outlined"}
              aria-pressed={on}
              onClick={() => {
                togglePreset(preset);
              }}
            />
          );
        })}
      </Stack>
      <FormHelperText>{t("instructionsHelp")}</FormHelperText>
    </Stack>
  );
}

/** Which server answers, OpenRouter's model, and the no data retention filter */
function AnswerSettings(): ReactElement {
  const { t } = useTranslation("agentChat");
  const [endpointsJson] = useAppConfigurationValue<string>(ENDPOINTS_SETTING);
  const [endpointId, setEndpointId] = useAppConfigurationValue<string>(ENDPOINT_SETTING);
  const [zdrOnly = false, setZdrOnly] = useAppConfigurationValue<boolean>(ZDR_SETTING);
  const endpoints = useMemo(() => parseEndpoints(endpointsJson), [endpointsJson]);
  const usable = zdrOnly ? endpoints.filter(isLocalEndpoint) : endpoints;
  const inUse = usable.find((endpoint) => endpoint.id === endpointId);

  const { allModels, models, model, setModel, modelsError } = useAgentModel();

  return (
    <Stack gap={1.5}>
      <TextField
        select
        fullWidth
        label={t("answerWith")}
        value={inUse?.id ?? OPENROUTER}
        onChange={(event) =>
          void setEndpointId(event.target.value === OPENROUTER ? undefined : event.target.value)
        }
      >
        <MenuItem value={OPENROUTER}>OpenRouter</MenuItem>
        {usable.map((endpoint) => (
          <MenuItem key={endpoint.id} value={endpoint.id}>
            {endpoint.name}
          </MenuItem>
        ))}
      </TextField>
      {inUse == undefined && (
        <Autocomplete
          fullWidth
          options={models}
          value={model ?? null}
          loading={allModels.length === 0 && modelsError == undefined}
          getOptionLabel={(option) => option.name}
          isOptionEqualToValue={(option, value) => option.id === value.id}
          onChange={(_event, picked) => {
            // Clearing keeps the model: the chat needs one
            if (picked != undefined) {
              setModel(picked.id);
            }
          }}
          renderInput={(params) => (
            <TextField
              {...params}
              label={t("defaultModel")}
              error={modelsError != undefined}
              helperText={modelsError}
            />
          )}
        />
      )}
      <Stack>
        <FormControlLabel
          control={
            <Checkbox checked={zdrOnly} onChange={(_event, checked) => void setZdrOnly(checked)} />
          }
          label={t("filterZdr")}
        />
        <FormHelperText>{t("filterZdrTooltip")}</FormHelperText>
      </Stack>
    </Stack>
  );
}

/** The user's own servers: add, change and remove them */
function ServerSettings(): ReactElement {
  const { t } = useTranslation("agentChat");
  const { classes } = useStyles();
  const [endpointsJson] = useAppConfigurationValue<string>(ENDPOINTS_SETTING);
  const endpoints = useMemo(() => parseEndpoints(endpointsJson), [endpointsJson]);
  /** The server form, open on a server or on a new one ("new") */
  const [editing, setEditing] = useState<Endpoint | "new">();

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

  return (
    <Stack gap={1} alignItems="flex-start">
      <FormLabel>{t("servers")}</FormLabel>
      {endpoints.length > 0 && (
        <List dense disablePadding className={classes.list}>
          {endpoints.map((endpoint) => (
            <ListItem
              key={endpoint.id}
              className={classes.row}
              secondaryAction={
                <Tooltip title={t("editServer")}>
                  <IconButton
                    edge="end"
                    size="small"
                    aria-label={t("editServer")}
                    onClick={() => {
                      setEditing(endpoint);
                    }}
                  >
                    <EditOutlinedIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              }
            >
              <ListItemText
                primary={endpoint.name}
                secondary={`${endpoint.model} · ${endpoint.baseUrl}`}
                slotProps={{ primary: { noWrap: true }, secondary: { noWrap: true } }}
              />
            </ListItem>
          ))}
        </List>
      )}
      <Button
        size="small"
        startIcon={<AddIcon />}
        onClick={() => {
          setEditing("new");
        }}
      >
        {t("addServerTitle")}
      </Button>
      <FormHelperText>{t("addServerHint")}</FormHelperText>
    </Stack>
  );
}

/** Whether this browser is logged in to OpenRouter, with its credits and usage */
function OpenRouterSettings(): ReactElement {
  const { t } = useTranslation("agentChat");
  const [apiKey, setApiKey] = useAppConfigurationValue<string>(KEY_SETTING);
  const { dialogActions, sidebarActions } = useWorkspaceActions();
  return (
    <Stack gap={1} alignItems="flex-start">
      <FormLabel>OpenRouter</FormLabel>
      <Typography variant="body2" color="text.secondary">
        {apiKey != undefined ? t("loggedIn") : t("loggedOut")}
      </Typography>
      <Stack direction="row" gap={2} alignItems="center" flexWrap="wrap">
        {apiKey != undefined ? (
          <Button size="small" color="error" onClick={() => void setApiKey(undefined)}>
            {t("logout")}
          </Button>
        ) : (
          // The login opens OpenRouter's window from the chat, which also says what it means.
          <Button
            size="small"
            variant="contained"
            onClick={() => {
              dialogActions.preferences.close();
              sidebarActions.right.selectItem("agent");
            }}
          >
            {t("login")}
          </Button>
        )}
        <Link variant="body2" href={CREDITS_URL} target="_blank" rel="noopener">
          {t("addCredits")}
        </Link>
        <Link variant="body2" href={ACTIVITY_URL} target="_blank" rel="noopener">
          {t("usage")}
        </Link>
      </Stack>
    </Stack>
  );
}

/** The questions saved from the chat, offered in every new chat: reorder or remove them */
function SavedQuestions(): ReactElement {
  const { t } = useTranslation("agentChat");
  const { classes } = useStyles();
  const [promptsJson, setPromptsJson] = useAppConfigurationValue<string>(PROMPTS_SETTING);
  const prompts = useMemo(() => parseStringList(promptsJson), [promptsJson]);
  const save = (next: string[]) => void setPromptsJson(JSON.stringify(next));
  return (
    <Stack gap={1}>
      <FormLabel>{t("savedQuestions")}</FormLabel>
      {prompts.length === 0 ? (
        <FormHelperText>{t("noSavedQuestions")}</FormHelperText>
      ) : (
        <List dense disablePadding className={classes.list}>
          {prompts.map((prompt, i) => (
            <ListItem
              key={`${i}-${prompt}`}
              className={classes.row}
              secondaryAction={
                <Stack direction="row">
                  <IconButton
                    size="small"
                    aria-label={t("moveUp")}
                    disabled={i === 0}
                    onClick={() => {
                      save(moveItem(prompts, i, i - 1));
                    }}
                  >
                    <ArrowUpwardIcon fontSize="small" />
                  </IconButton>
                  <IconButton
                    size="small"
                    aria-label={t("moveDown")}
                    disabled={i === prompts.length - 1}
                    onClick={() => {
                      save(moveItem(prompts, i, i + 1));
                    }}
                  >
                    <ArrowDownwardIcon fontSize="small" />
                  </IconButton>
                  <IconButton
                    edge="end"
                    size="small"
                    aria-label={t("deleteQuestion")}
                    onClick={() => {
                      save(prompts.filter((_, j) => j !== i));
                    }}
                  >
                    <DeleteOutlineIcon fontSize="small" />
                  </IconButton>
                </Stack>
              }
            >
              <ListItemText
                primary={prompt}
                title={prompt}
                className={classes.questionText}
                slotProps={{ primary: { noWrap: true } }}
              />
            </ListItem>
          ))}
        </List>
      )}
    </Stack>
  );
}

/** Tools the user chose "Always allow" for on the approval card: ask again for each */
function AlwaysAllowed(): ReactElement {
  const { t } = useTranslation("agentChat");
  const { classes } = useStyles();
  const [json, setJson] = useAppConfigurationValue<string>(ALWAYS_ALLOW_SETTING);
  const allowed = useMemo(() => alwaysAllowedTools(json), [json]);
  return (
    <Stack gap={1}>
      <FormLabel>{t("alwaysAllowed")}</FormLabel>
      {allowed.length === 0 ? (
        <FormHelperText>{t("alwaysAllowedNone")}</FormHelperText>
      ) : (
        <List dense disablePadding className={classes.list}>
          {allowed.map((tool) => (
            <ListItem
              key={tool}
              className={classes.row}
              secondaryAction={
                <Button
                  size="small"
                  onClick={() => {
                    const rest = allowed.filter((other) => other !== tool);
                    void setJson(rest.length > 0 ? JSON.stringify(rest) : undefined);
                  }}
                >
                  {t("revokeAlwaysAllow")}
                </Button>
              }
            >
              <ListItemText primary={t(ALWAYS_LABELS[tool]!)} />
            </ListItem>
          ))}
        </List>
      )}
    </Stack>
  );
}

function NotifySetting(): ReactElement {
  const { t } = useTranslation("agentChat");
  const [notify = false, setNotify] = useAppConfigurationValue<boolean>(NOTIFY_SETTING);
  return (
    <Stack>
      <FormControlLabel
        control={
          <Checkbox
            checked={notify}
            onChange={(_event, checked) => {
              void setNotify(checked);
              // The browser asks once; a denial leaves the unread dot on the Agent tab.
              if (checked && "Notification" in window) {
                void Notification.requestPermission();
              }
            }}
          />
        }
        label={t("notifyLabel")}
      />
      <FormHelperText>{t("notifyHelp")}</FormHelperText>
    </Stack>
  );
}

/** Shown in the chat header while custom instructions are set; opens them in the settings. */
export function InstructionsIndicator(): ReactElement | undefined {
  const { t } = useTranslation("agentChat");
  const instructions = useAgentInstructions();
  const { dialogActions } = useWorkspaceActions();
  if (instructions == undefined) {
    return undefined;
  }
  return (
    <Tooltip title={`${t("instructionsOn")}: ${instructions}`}>
      <IconButton
        size="small"
        color="primary"
        aria-label={t("instructionsOn")}
        onClick={() => {
          dialogActions.preferences.open("agent");
        }}
      >
        <TuneIcon fontSize="small" />
      </IconButton>
    </Tooltip>
  );
}
