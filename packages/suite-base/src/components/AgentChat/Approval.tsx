// SPDX-License-Identifier: MPL-2.0

import { Button, Typography } from "@mui/material";
import { ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { makeStyles } from "tss-react/mui";

import Stack from "@lichtblick/suite-base/components/Stack";
import { fontMonospace } from "@lichtblick/theme";

import { AgentTool } from "./tools";

type Decision = "allow" | "deny";

export type PendingApproval = {
  summary: string;
  detail?: string;
  decide: (decision: Decision) => void;
};

const DECLINED = "The user declined this change. Don't try it again; ask what they want instead.";

/**
 * Wrap tools that change something. Layout changes run at once: the chat's Undo takes back all
 * of an answer's changes, so asking for each one only gets in the way. Changes Undo can't take
 * back (`ask`: a script runs code, a screenshot shares the tab) wait for the user every time.
 * `onApproved` runs right before a change.
 */
export function useApprovedTools(
  tools: readonly AgentTool[],
  onApproved: () => void,
): { tools: AgentTool[]; pending: PendingApproval | undefined } {
  const [pending, setPending] = useState<PendingApproval | undefined>();

  const wrapped = useMemo(
    () =>
      tools.map((tool): AgentTool => {
        const { confirm } = tool;
        if (confirm == undefined) {
          return tool;
        }
        return {
          ...tool,
          run: async (input, signal) => {
            const request = confirm(input);
            if (request.ask === true) {
              const decision = signal.aborted
                ? "deny"
                : await new Promise<Decision>((resolve) => {
                    const onAbort = () => {
                      resolve("deny");
                    };
                    signal.addEventListener("abort", onAbort, { once: true });
                    setPending({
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
            } else if (signal.aborted) {
              return DECLINED;
            }
            onApproved();
            return await tool.run(input, signal);
          },
        };
      }),
    [onApproved, tools],
  );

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
