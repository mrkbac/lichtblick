// SPDX-License-Identifier: MPL-2.0

import AccountBalanceWalletOutlinedIcon from "@mui/icons-material/AccountBalanceWalletOutlined";
import BugReportOutlinedIcon from "@mui/icons-material/BugReportOutlined";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import DnsOutlinedIcon from "@mui/icons-material/DnsOutlined";
import LogoutIcon from "@mui/icons-material/Logout";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import ReceiptLongOutlinedIcon from "@mui/icons-material/ReceiptLongOutlined";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
import {
  Divider,
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Tooltip,
} from "@mui/material";
import { useSnackbar } from "notistack";
import { ReactElement, useState } from "react";
import { useTranslation } from "react-i18next";

import { useWorkspaceActions } from "@lichtblick/suite-base/context/Workspace/useWorkspaceActions";
import clipboard from "@lichtblick/suite-base/util/clipboard";

import { ACTIVITY_URL, ChatMessage, CREDITS_URL, isQuestion } from "./openrouter";

/** The conversation as Markdown, questions and answers only, to paste into notes or a ticket. */
export function chatMarkdown(history: readonly ChatMessage[]): string {
  return history
    .flatMap((message) => {
      if (isQuestion(message)) {
        return [`**You:** ${message.content}`];
      }
      if (message.role === "assistant" && message.content != undefined && message.content !== "") {
        return [message.content];
      }
      return [];
    })
    .join("\n\n");
}

/**
 * Things needed now and then, kept out of the header: copying the chat, adding a server, and for
 * OpenRouter the credit left, usage and logging out. One line each; what an item does shows on hover.
 */
export function ChatMenu({
  history,
  getDebugInfo,
  running,
  credit,
  onAddServer,
  onLogout,
}: {
  history: readonly ChatMessage[];
  getDebugInfo: () => string;
  running: boolean;
  /** US$ left on OpenRouter, when known */
  credit?: number;
  onAddServer: () => void;
  /** Undefined while the user's own server is in use: then there's no OpenRouter usage or login */
  onLogout?: () => void;
}): ReactElement {
  const { t } = useTranslation("agentChat");
  const { enqueueSnackbar } = useSnackbar();
  const { dialogActions } = useWorkspaceActions();
  const [anchor, setAnchor] = useState<HTMLElement | undefined>();
  const close = () => {
    setAnchor(undefined);
  };
  const copy = (text: string) => {
    close();
    clipboard
      .copy(text)
      .then(() => enqueueSnackbar(t("copied"), { variant: "success" }))
      .catch(() => enqueueSnackbar(t("copyFailed"), { variant: "error" }));
  };
  const empty = history.length === 0;

  return (
    <>
      <Tooltip title={t("more")}>
        <IconButton
          size="small"
          aria-label={t("more")}
          aria-haspopup="menu"
          aria-expanded={anchor != undefined}
          onClick={(event) => {
            setAnchor(event.currentTarget);
          }}
        >
          <MoreVertIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Menu
        anchorEl={anchor}
        open={anchor != undefined}
        onClose={close}
        slotProps={{ list: { dense: true } }}
      >
        <Tooltip title={t("copyChatHint")} placement="left">
          <MenuItem
            disabled={empty}
            onClick={() => {
              copy(chatMarkdown(history));
            }}
          >
            <ListItemIcon>
              <ContentCopyIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t("copyChat")}</ListItemText>
          </MenuItem>
        </Tooltip>
        <Tooltip title={t("copyDebugInfoHint")} placement="left">
          <MenuItem
            disabled={empty}
            onClick={() => {
              copy(getDebugInfo());
            }}
          >
            <ListItemIcon>
              <BugReportOutlinedIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t("copyDebugInfo")}</ListItemText>
          </MenuItem>
        </Tooltip>
        <Divider />
        {onLogout && (
          <Tooltip title={t("creditTooltip")} placement="left">
            <MenuItem
              component="a"
              href={CREDITS_URL}
              target="_blank"
              rel="noopener"
              onClick={close}
            >
              <ListItemIcon>
                <AccountBalanceWalletOutlinedIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>
                {credit == undefined
                  ? t("credits")
                  : t("creditLeft", { amount: credit.toFixed(2) })}
              </ListItemText>
            </MenuItem>
          </Tooltip>
        )}
        {onLogout && (
          <Tooltip title={t("usageHint")} placement="left">
            <MenuItem
              component="a"
              href={ACTIVITY_URL}
              target="_blank"
              rel="noopener"
              onClick={close}
            >
              <ListItemIcon>
                <ReceiptLongOutlinedIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>{t("usage")}</ListItemText>
            </MenuItem>
          </Tooltip>
        )}
        <Tooltip title={t("addServerHint")} placement="left">
          <MenuItem
            disabled={running}
            onClick={() => {
              close();
              onAddServer();
            }}
          >
            <ListItemIcon>
              <DnsOutlinedIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t("addServerTitle")}</ListItemText>
          </MenuItem>
        </Tooltip>
        <MenuItem
          onClick={() => {
            close();
            dialogActions.preferences.open("agent");
          }}
        >
          <ListItemIcon>
            <SettingsOutlinedIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t("agentSettings")}</ListItemText>
        </MenuItem>
        {onLogout && <Divider />}
        {onLogout && (
          <MenuItem
            disabled={running}
            onClick={() => {
              close();
              onLogout();
            }}
          >
            <ListItemIcon>
              <LogoutIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText>{t("logout")}</ListItemText>
          </MenuItem>
        )}
      </Menu>
    </>
  );
}
