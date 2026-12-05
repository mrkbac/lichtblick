// SPDX-License-Identifier: MPL-2.0

import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import {
  Autocomplete,
  Chip,
  IconButton,
  Link,
  ListSubheader,
  Paper,
  PaperProps,
  Popper,
  PopperProps,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { ReactElement, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { makeStyles } from "tss-react/mui";

import Stack from "@lichtblick/suite-base/components/Stack";

import { Endpoint } from "./endpoints";
import { formatContext, formatPrice, ModelInfo, recommendedModels } from "./models";
import { CREDITS_URL } from "./openrouter";

/** An OpenRouter model or one of the user's own servers */
type Option = { group: string; model: ModelInfo } | { group: string; endpoint: Endpoint };

const optionId = (option: Option) =>
  "model" in option ? option.model.id : `endpoint:${option.endpoint.id}`;

/** Narrow the list: each filter keeps only the models that have it. */
type Filters = { free: boolean; zdr: boolean; vision: boolean };

const useStyles = makeStyles()((theme) => ({
  input: { minWidth: 0, flex: 1 },
  popper: { width: "min(440px, 90vw) !important" },
  row: { width: "100%", minWidth: 0 },
  name: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  meta: { color: theme.palette.text.secondary, whiteSpace: "nowrap" },
  subtle: {
    color: theme.palette.text.secondary,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  free: { color: theme.palette.success.main, whiteSpace: "nowrap" },
  header: { lineHeight: 2.5 },
  group: { padding: 0 },
  filters: {
    display: "flex",
    flexWrap: "wrap",
    gap: theme.spacing(0.5),
    padding: theme.spacing(1, 1, 0.5),
  },
}));

/**
 * Pick from hundreds of OpenRouter models without wading through them: the user's own servers and
 * recommended models come first, everything else is one search away, each with its price.
 */
export function ModelPicker({
  models,
  value,
  credit,
  onChange,
  endpoints,
  endpoint,
  onPickEndpoint,
  onEditEndpoint,
  zdrOnly,
  onToggleZdr,
}: {
  models: ModelInfo[];
  /** Undefined when the filters leave nothing: the picker stays so they can be turned off. */
  value: ModelInfo | undefined;
  /** US$ left for paid models, undefined when unknown. Paid models are disabled at 0. */
  credit?: number;
  onChange: (model: ModelInfo) => void;
  /** The user's own servers, listed above OpenRouter's models */
  endpoints: Endpoint[];
  /** The server in use instead of OpenRouter */
  endpoint: Endpoint | undefined;
  onPickEndpoint: (endpoint: Endpoint) => void;
  onEditEndpoint: (endpoint: Endpoint) => void;
  /** Kept by the caller: it also limits the requests to providers that keep no data. */
  zdrOnly: boolean;
  onToggleZdr: () => void;
}): ReactElement {
  const { t } = useTranslation("agentChat");
  const { classes } = useStyles();
  const [free, setFree] = useState(false);
  const [vision, setVision] = useState(false);
  const filters: Filters = { free, zdr: zdrOnly, vision };
  const chips: { key: keyof Filters; label: string; tooltip: string; toggle: () => void }[] = [
    {
      key: "free",
      label: t("filterFree"),
      tooltip: t("freeTooltip"),
      toggle: () => {
        setFree(!free);
      },
    },
    { key: "zdr", label: t("filterZdr"), tooltip: t("filterZdrTooltip"), toggle: onToggleZdr },
    {
      key: "vision",
      label: t("filterVision"),
      tooltip: t("filterVisionTooltip"),
      toggle: () => {
        setVision(!vision);
      },
    },
  ];

  const options = useMemo((): Option[] => {
    const shown = models.filter(
      (m) => (!free || m.free) && (!zdrOnly || m.zdr) && (!vision || m.vision),
    );
    const recommended = recommendedModels(shown);
    const servers = t("groupServers");
    return [
      ...endpoints.filter((e) => !vision || e.vision).map((e) => ({ group: servers, endpoint: e })),
      ...recommended.map((model) => ({ group: t("groupRecommended"), model })),
      ...shown
        .filter((m) => m.free)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((model) => ({ group: t("groupFree"), model })),
      ...shown
        .filter((m) => !m.free)
        .sort((a, b) => a.inputPerM + a.outputPerM - (b.inputPerM + b.outputPerM))
        .map((model) => ({ group: t("groupPaid"), model })),
    ];
  }, [endpoints, free, models, t, vision, zdrOnly]);

  const canPay = credit == undefined || credit > 0;

  // A stable object: a new one each render would reset the search text on every keystroke.
  const selected = useMemo(
    (): Option | null =>
      endpoint != undefined
        ? { group: "", endpoint }
        : value == undefined
          ? null
          : { group: "", model: value },
    [endpoint, value],
  );

  return (
    <Autocomplete<Option, false, boolean>
      className={classes.input}
      size="small"
      disableClearable={selected != undefined}
      autoHighlight
      options={options}
      value={selected}
      groupBy={(option) => option.group}
      getOptionLabel={(option) => ("model" in option ? option.model.name : option.endpoint.model)}
      getOptionKey={(option) => `${option.group}/${optionId(option)}`}
      getOptionDisabled={(option) => "model" in option && !option.model.free && !canPay}
      isOptionEqualToValue={(option, current) => optionId(option) === optionId(current)}
      filterOptions={(all, { inputValue }) => {
        const words = inputValue.toLowerCase().split(/\s+/).filter(Boolean);
        return all.filter((option) => {
          const text = (
            "model" in option
              ? `${option.model.name} ${option.model.provider} ${option.model.id}`
              : `${option.endpoint.name} ${option.endpoint.model}`
          ).toLowerCase();
          return words.every((word) => text.includes(word));
        });
      }}
      onChange={(_event, option) => {
        if (option == undefined) {
          return;
        }
        if ("model" in option) {
          onChange(option.model);
        } else {
          onPickEndpoint(option.endpoint);
        }
      }}
      noOptionsText={t("noModelsMatch")}
      slots={{
        popper: (props: PopperProps) => (
          <Popper {...props} className={classes.popper} placement="bottom-start" />
        ),
        paper: ({ children, ...props }: PaperProps) => (
          <Paper {...props}>
            {/* Mouse down would blur the search field and close the list. */}
            <div
              className={classes.filters}
              onMouseDown={(event) => {
                event.preventDefault();
              }}
            >
              {chips.map(({ key, label, tooltip, toggle }) => (
                <Tooltip key={key} title={tooltip}>
                  <Chip
                    size="small"
                    label={label}
                    color={filters[key] ? "primary" : "default"}
                    variant={filters[key] ? "filled" : "outlined"}
                    aria-pressed={filters[key]}
                    onClick={toggle}
                  />
                </Tooltip>
              ))}
            </div>
            {children}
          </Paper>
        ),
      }}
      renderGroup={(params) => (
        <li key={params.key}>
          <ListSubheader className={classes.header}>
            {params.group}
            {params.group === t("groupPaid") && !canPay && (
              <>
                {" · "}
                {t("needsCredits")}{" "}
                <Link href={CREDITS_URL} target="_blank" rel="noopener">
                  {t("addCredits")}
                </Link>
              </>
            )}
          </ListSubheader>
          <ul className={classes.group}>{params.children}</ul>
        </li>
      )}
      renderOption={({ key, ...props }, option) => {
        if ("endpoint" in option) {
          const { endpoint: server } = option;
          return (
            <li key={key} {...props}>
              <Stack direction="row" alignItems="center" gap={1} className={classes.row}>
                <Stack flex="auto" className={classes.row}>
                  <Typography variant="body2" className={classes.name}>
                    {server.model}
                  </Typography>
                  <Typography variant="caption" className={classes.subtle}>
                    {server.name}
                  </Typography>
                </Stack>
                <Tooltip title={t("editServer")}>
                  <IconButton
                    size="small"
                    aria-label={t("editServer")}
                    onClick={(event) => {
                      // Edit, don't pick.
                      event.stopPropagation();
                      onEditEndpoint(server);
                    }}
                  >
                    <EditOutlinedIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Stack>
            </li>
          );
        }
        const { model } = option;
        return (
          <li key={key} {...props}>
            <Stack direction="row" alignItems="center" gap={1} className={classes.row}>
              <Stack flex="auto" className={classes.row}>
                <Typography variant="body2" className={classes.name}>
                  {model.name}
                </Typography>
                <Typography variant="caption" className={classes.meta}>
                  {model.provider} · {formatContext(model.contextLength)}
                </Typography>
              </Stack>
              <Tooltip title={model.free ? t("freeTooltip") : t("priceTooltip")}>
                <Typography variant="caption" className={model.free ? classes.free : classes.meta}>
                  {model.free ? t("free") : formatPrice(model)}
                </Typography>
              </Tooltip>
            </Stack>
          </li>
        );
      }}
      renderInput={(params) => (
        <TextField
          {...params}
          variant="standard"
          placeholder={t("searchModels")}
          aria-label={t("model")}
          slotProps={{
            ...params.slotProps,
            input: {
              ...params.slotProps.input,
              disableUnderline: true,
            },
          }}
        />
      )}
    />
  );
}
