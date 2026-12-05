// SPDX-License-Identifier: MPL-2.0

import { Button, Typography } from "@mui/material";
import { ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { makeStyles } from "tss-react/mui";

import Stack from "@lichtblick/suite-base/components/Stack";
import { useAppConfiguration } from "@lichtblick/suite-base/context/AppConfigurationContext";
import { fontMonospace } from "@lichtblick/theme";

import { ALWAYS_ALLOW_SETTING, parseStringList } from "./settingKeys";
import { AgentTool } from "./tools";

/** "always" allows this call and every later call of the same tool */
type Decision = "allow" | "always" | "deny";

export type PendingApproval = {
  /** The tool's name, which "Always allow" remembers */
  tool: string;
  summary: string;
  detail?: string;
  decide: (decision: Decision) => void;
};

const DECLINED = "The user declined this change. Don't try it again; ask what they want instead.";

/**
 * The tools "Always allow" is offered for, with its label. Opt-in: other `ask` tools (a setting's
 * action that can't be undone) ask every time, even if the stored setting names them.
 */
export const ALWAYS_LABELS: Partial<
  Record<string, "alwaysAllowScripts" | "alwaysAllowScreenshots" | "alwaysAllowClips">
> = {
  write_user_script: "alwaysAllowScripts",
  look_at_panel: "alwaysAllowScreenshots",
  record_clip: "alwaysAllowClips",
};

/** The always-allowed tools, from the stored setting, limited to ALWAYS_LABELS */
export function alwaysAllowedTools(json: string | undefined): string[] {
  return parseStringList(json).filter((tool) => ALWAYS_LABELS[tool] != undefined);
}

/**
 * Wrap tools that change something. Layout changes run at once: the chat's Undo takes back all
 * of an answer's changes, so asking for each one only gets in the way. Changes Undo can't take
 * back (`ask`: a script runs code, a screenshot shares the tab) wait for the user, unless they
 * chose "Always allow" for that tool. `onApproved` runs right before a change.
 */
export function useApprovedTools(
  tools: readonly AgentTool[],
  onApproved: () => void,
): { tools: AgentTool[]; pending: PendingApproval | undefined } {
  const [pending, setPending] = useState<PendingApproval | undefined>();
  const appConfiguration = useAppConfiguration();

  const wrapped = useMemo(() => {
    // Read at each call, so a running answer sees a choice made during it.
    const readAlwaysAllowed = () =>
      alwaysAllowedTools(appConfiguration.get(ALWAYS_ALLOW_SETTING) as string | undefined);
    return tools.map((tool): AgentTool => {
      const { confirm } = tool;
      if (confirm == undefined) {
        return tool;
      }
      return {
        ...tool,
        run: async (input, signal) => {
          const request = confirm(input);
          if (request.ask === true && !readAlwaysAllowed().includes(tool.name)) {
            const decision = signal.aborted
              ? "deny"
              : await new Promise<Decision>((resolve) => {
                  const onAbort = () => {
                    resolve("deny");
                  };
                  signal.addEventListener("abort", onAbort, { once: true });
                  setPending({
                    tool: tool.name,
                    summary: request.summary,
                    detail: request.detail,
                    decide: (choice) => {
                      signal.removeEventListener("abort", onAbort);
                      resolve(choice);
                    },
                  });
                });
            setPending(undefined);
            // Allow clicked after Stop changes nothing: the user stopped the agent.
            if (decision === "deny" || signal.aborted) {
              return DECLINED;
            }
            if (decision === "always") {
              const next = JSON.stringify([...readAlwaysAllowed(), tool.name]);
              void appConfiguration.set(ALWAYS_ALLOW_SETTING, next);
            }
          } else if (signal.aborted) {
            return DECLINED;
          }
          onApproved();
          return await tool.run(input, signal);
        },
      };
    });
  }, [appConfiguration, onApproved, tools]);

  return { tools: wrapped, pending };
}

const useStyles = makeStyles()((theme) => ({
  card: {
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: theme.shape.borderRadius,
    padding: theme.spacing(1.25),
    display: "flex",
    flexDirection: "column",
    gap: theme.spacing(1),
  },
  summary: { fontWeight: 600 },
  detail: {
    margin: 0,
    maxHeight: 180,
    overflow: "auto",
    padding: theme.spacing(0.75, 1),
    borderRadius: theme.shape.borderRadius,
    backgroundColor: theme.palette.action.hover,
    fontFamily: fontMonospace,
    fontSize: theme.typography.caption.fontSize,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  },
}));

/** What the agent wants to change, with the choices to allow it */
export function ApprovalCard({ pending }: { pending: PendingApproval }): ReactElement {
  const { t } = useTranslation("agentChat");
  const { classes } = useStyles();
  const alwaysLabel = ALWAYS_LABELS[pending.tool];
  const allowRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Not while the user types a follow-up: their next Enter would allow what they haven't read.
    const active = document.activeElement;
    if (!(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) {
      allowRef.current?.focus();
    }
  }, []);
  return (
    <div className={classes.card} role="alertdialog" aria-label={pending.summary}>
      <Typography variant="body2" className={classes.summary}>
        {pending.summary}
      </Typography>
      {pending.detail != undefined && <pre className={classes.detail}>{pending.detail}</pre>}
      <Stack direction="row" gap={0.5} flexWrap="wrap">
        <Button
          size="small"
          variant="contained"
          ref={allowRef}
          onClick={() => {
            pending.decide("allow");
          }}
        >
          {t("allow")}
        </Button>
        {alwaysLabel != undefined && (
          <Button
            size="small"
            variant="outlined"
            onClick={() => {
              pending.decide("always");
            }}
          >
            {t(alwaysLabel)}
          </Button>
        )}
        <Button
          size="small"
          color="inherit"
          onClick={() => {
            pending.decide("deny");
          }}
        >
          {t("deny")}
        </Button>
      </Stack>
    </div>
  );
}
