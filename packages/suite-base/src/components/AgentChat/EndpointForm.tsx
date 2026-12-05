// SPDX-License-Identifier: MPL-2.0

import {
  Alert,
  Autocomplete,
  Button,
  Checkbox,
  Chip,
  FormControlLabel,
  TextField,
  Typography,
} from "@mui/material";
import { ReactElement, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import Stack from "@lichtblick/suite-base/components/Stack";
import { randomUUID } from "@lichtblick/suite-base/util/randomUUID";

import {
  DEFAULT_MAX_TOKENS,
  Endpoint,
  ENDPOINT_PRESETS,
  isLocalEndpoint,
  MIN_CONTEXT_TOKENS,
  listEndpointModels,
} from "./endpoints";

/** What the model list was last asked of: only finished input, so the key goes to no half-typed host. */
type Probe = { name: string; baseUrl: string; apiKey: string };

type Models =
  | { state: "idle" | "loading" }
  | { state: "loaded"; ids: string[] }
  | { state: "failed"; message: string };

/**
 * Add or change a server that speaks the OpenAI chat completions API. Asking it for its models once
 * the URL or key is entered (on leaving the field) tests the connection too, so a CORS or key
 * problem shows here, not on the first question.
 */
export function EndpointForm({
  initial,
  zdrOnly,
  onSave,
  onCancel,
  onDelete,
}: {
  initial: Endpoint | undefined;
  /** Only servers on this machine are usable: nothing tells us what a remote one keeps. */
  zdrOnly: boolean;
  onSave: (endpoint: Endpoint) => void;
  onCancel: () => void;
  onDelete?: () => void;
}): ReactElement {
  const { t } = useTranslation("agentChat");
  const [name, setName] = useState(initial?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState(initial?.apiKey ?? "");
  const [model, setModel] = useState(initial?.model ?? "");
  const [vision, setVision] = useState(initial?.vision ?? false);
  const [maxTokens, setMaxTokens] = useState(initial?.maxTokens?.toString() ?? "");
  const [contextTokens, setContextTokens] = useState(initial?.contextTokens?.toString() ?? "");
  const [models, setModels] = useState<Models>({ state: "idle" });
  const [probe, setProbe] = useState<Probe | undefined>(
    initial && { name: initial.name, baseUrl: initial.baseUrl, apiKey: initial.apiKey ?? "" },
  );
  /** Ask again only when the URL or key changed since the last time */
  const probeWith = (next: Probe) => {
    setProbe((last) =>
      last?.baseUrl === next.baseUrl && last.apiKey === next.apiKey ? last : next,
    );
  };
  const probeNow = () => {
    probeWith({ name, baseUrl, apiKey });
  };

  useEffect(() => {
    if (probe == undefined || probe.baseUrl.trim() === "") {
      setModels({ state: "idle" });
      return;
    }
    const controller = new AbortController();
    setModels({ state: "loading" });
    listEndpointModels(
      {
        name: probe.name.trim() || t("server"),
        baseUrl: probe.baseUrl,
        apiKey: probe.apiKey,
        model: "",
      },
      controller.signal,
    ).then(
      (ids) => {
        setModels({ state: "loaded", ids });
      },
      (err: unknown) => {
        if (!controller.signal.aborted) {
          setModels({
            state: "failed",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      },
    );
    return () => {
      controller.abort();
    };
  }, [probe, t]);

  const blockedByZdr = zdrOnly && baseUrl.trim() !== "" && !isLocalEndpoint({ baseUrl });
  const maxTokensValue = maxTokens.trim() === "" ? undefined : Number(maxTokens);
  const maxTokensInvalid =
    maxTokensValue != undefined && !(Number.isInteger(maxTokensValue) && maxTokensValue > 0);
  const contextValue = contextTokens.trim() === "" ? undefined : Number(contextTokens);
  const contextInvalid =
    contextValue != undefined && !(Number.isInteger(contextValue) && contextValue > 0);
  const canSave =
    baseUrl.trim() !== "" &&
    model.trim() !== "" &&
    !blockedByZdr &&
    !maxTokensInvalid &&
    !contextInvalid;
  const save = () => {
    if (!canSave) {
      return;
    }
    onSave({
      id: initial?.id ?? randomUUID(),
      name: name.trim() || new URL(baseUrl.trim(), window.location.href).host,
      baseUrl: baseUrl.trim(),
      ...(apiKey.trim() !== "" && { apiKey: apiKey.trim() }),
      model: model.trim(),
      vision,
      ...(maxTokensValue != undefined && { maxTokens: maxTokensValue }),
      ...(contextValue != undefined && { contextTokens: contextValue }),
    });
  };

  const modelHelp =
    models.state === "loading"
      ? t("serverModelsLoading")
      : models.state === "loaded"
        ? t("serverModelsLoaded", { count: models.ids.length })
        : models.state === "failed"
          ? models.message
          : t("serverModelHelp");

  return (
    <Stack gap={1.5} padding={2}>
      <Typography variant="subtitle2">{initial ? t("editServer") : t("addServerTitle")}</Typography>
      <Typography variant="body2" color="text.secondary">
        {t("serverIntro")}
      </Typography>
      {initial == undefined && (
        <Stack direction="row" gap={0.5} flexWrap="wrap">
          {ENDPOINT_PRESETS.map((preset) => (
            <Chip
              key={preset.name}
              size="small"
              label={preset.name}
              variant={baseUrl === preset.baseUrl ? "filled" : "outlined"}
              color={baseUrl === preset.baseUrl ? "primary" : "default"}
              onClick={() => {
                // A key typed for one host must not go to another.
                const key = preset.baseUrl === baseUrl ? apiKey : "";
                setName(preset.name);
                setBaseUrl(preset.baseUrl);
                setApiKey(key);
                probeWith({ name: preset.name, baseUrl: preset.baseUrl, apiKey: key });
              }}
            />
          ))}
        </Stack>
      )}
      <TextField
        label={t("serverName")}
        size="small"
        value={name}
        onChange={(event) => {
          setName(event.target.value);
        }}
      />
      <TextField
        label={t("serverUrl")}
        size="small"
        required
        placeholder="http://localhost:11434/v1"
        helperText={t("serverUrlHelp")}
        value={baseUrl}
        onChange={(event) => {
          setBaseUrl(event.target.value);
        }}
        onBlur={probeNow}
      />
      <TextField
        label={t("serverKey")}
        type="password"
        size="small"
        autoComplete="off"
        helperText={t("serverKeyHelp")}
        value={apiKey}
        onChange={(event) => {
          setApiKey(event.target.value);
        }}
        onBlur={probeNow}
      />
      <Autocomplete
        freeSolo
        size="small"
        options={models.state === "loaded" ? models.ids : []}
        inputValue={model}
        onInputChange={(_event, value) => {
          setModel(value);
        }}
        renderInput={(params) => (
          <TextField
            {...params}
            label={t("model")}
            required
            error={models.state === "failed"}
            helperText={modelHelp}
          />
        )}
      />
      <FormControlLabel
        control={
          <Checkbox
            size="small"
            checked={vision}
            onChange={(event) => {
              setVision(event.target.checked);
            }}
          />
        }
        label={<Typography variant="body2">{t("serverVision")}</Typography>}
      />
      <TextField
        label={t("serverMaxTokens")}
        size="small"
        type="number"
        slotProps={{ htmlInput: { min: 1, step: 1024 } }}
        placeholder={String(DEFAULT_MAX_TOKENS)}
        error={maxTokensInvalid}
        helperText={t("serverMaxTokensHelp", { default: DEFAULT_MAX_TOKENS })}
        value={maxTokens}
        onChange={(event) => {
          setMaxTokens(event.target.value);
        }}
      />
      <TextField
        label={t("serverContext")}
        size="small"
        type="number"
        slotProps={{ htmlInput: { min: 1, step: 1024 } }}
        error={contextInvalid}
        helperText={t("serverContextHelp")}
        value={contextTokens}
        onChange={(event) => {
          setContextTokens(event.target.value);
        }}
      />
      {contextValue != undefined && !contextInvalid && contextValue < MIN_CONTEXT_TOKENS && (
        <Alert severity="warning">{t("serverContextSmall", { min: MIN_CONTEXT_TOKENS })}</Alert>
      )}
      <Typography variant="body2" color="text.secondary">
        {t("serverPrivacy")}
      </Typography>
      {blockedByZdr && <Alert severity="info">{t("serverBlockedByZdr")}</Alert>}
      <Stack direction="row" gap={1}>
        <Button variant="contained" disabled={!canSave} onClick={save}>
          {t("save")}
        </Button>
        <Button color="inherit" onClick={onCancel}>
          {t("cancel")}
        </Button>
        <Stack flex="auto" />
        {onDelete && (
          <Button color="error" onClick={onDelete}>
            {t("removeServer")}
          </Button>
        )}
      </Stack>
    </Stack>
  );
}
