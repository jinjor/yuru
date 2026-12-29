import { useRef, useState } from "react";
import type { Result, UnexpectedError } from "../../shared/result";
import type { StartedTerminalRuntime } from "../../shared/sessions";
import type { TerminalRuntimeId } from "../../shared/terminal-runtimes";
import { useErrorToast } from "../lib/ErrorToast";
import { invoke } from "../lib/ipc";
import { useLive } from "../lib/useLive";
import {
  TerminalHost,
  type ExtraTerminalLinkFinder,
  type TerminalLinkPosition,
} from "../terminal-runtimes/TerminalHost";
import { MobileControl } from "../mobile-terminals/MobileControl";
import { OpenOnMobileButton } from "../mobile-terminals/OpenOnMobileButton";
import { TerminalPanel, type TerminalTab } from "../terminal-runtimes/TerminalPanel";
import { RateLimitStopBar } from "./RateLimitStopBar";
import { SessionProviderDot } from "./SessionProviderDot";
import { TopicTerminalHome } from "./TopicTerminalHome";
import { sortSessionsByIds, reorderSessionsByTabDrop } from "./sessionOrder";

type StartResult = Result<StartedTerminalRuntime, { kind: "already-starting" } | UnexpectedError>;

interface TopicTerminalPanelProps {
  topicId: string;
  onUrlActivate: (url: string) => void;
  onPathLinkActivate: (
    path: string,
    line: number | undefined,
    position: TerminalLinkPosition,
  ) => void;
  findExtraLinks: ExtraTerminalLinkFinder;
}

export function TopicTerminalPanel({
  topicId,
  onUrlActivate,
  onPathLinkActivate,
  findExtraLinks,
}: TopicTerminalPanelProps) {
  const showErrorToast = useErrorToast();
  const liveSessions = useLive("sessions:topicSessions", topicId).value?.sessions;
  const [pendingOrder, setPendingOrder] = useState<{ token: object; ids: string[] } | null>(null);
  const sessions =
    liveSessions && pendingOrder ? sortSessionsByIds(liveSessions, pendingOrder.ids) : liveSessions;
  const tabs: TerminalTab[] = (sessions ?? []).flatMap((session) =>
    session.state === "active" && session.terminalRuntimeId
      ? [
          {
            terminalRuntimeId: session.terminalRuntimeId,
            label: session.preview || "(no messages)",
            leading: (
              <SessionProviderDot
                provider={session.provider}
                state={session.state}
                activityState={session.activityState}
              />
            ),
            reorderId: session.sessionId,
          },
        ]
      : [],
  );

  const [selectedTerminalRuntimeId, setSelectedTerminalRuntimeId] =
    useState<TerminalRuntimeId | null>(null);

  const isBusyRef = useRef(false);
  const runExclusive = async (operation: () => Promise<void>): Promise<void> => {
    if (isBusyRef.current) {
      return;
    }
    isBusyRef.current = true;
    try {
      await operation();
    } finally {
      isBusyRef.current = false;
    }
  };

  const startSession = (start: () => Promise<StartResult>): Promise<void> =>
    runExclusive(async () => {
      const result = await start();
      if (!result.ok) {
        if (result.error.kind === "already-starting") {
          showErrorToast("This session is already starting.");
        } else {
          showErrorToast(result.error.message, result.error.detail);
        }
        return;
      }
      setSelectedTerminalRuntimeId(result.data.terminalRuntimeId);
    });

  const reorderSessions = (sessionIds: string[]): void => {
    const token = {};
    setPendingOrder({ token, ids: sessionIds });
    void invoke("sessions:reorder", topicId, sessionIds).then(() => {
      setPendingOrder((prev) => (prev?.token === token ? null : prev));
    });
  };

  return (
    <TerminalPanel
      tabs={tabs}
      selectedTerminalRuntimeId={selectedTerminalRuntimeId}
      onSelectTerminalRuntime={setSelectedTerminalRuntimeId}
      onReorderTabs={(tabSessionIds, movedSessionId) => {
        const sessionIds = (sessions ?? []).map((session) => session.sessionId);
        reorderSessions(reorderSessionsByTabDrop(sessionIds, tabSessionIds, movedSessionId));
      }}
      renderActions={(terminalRuntimeId) => (
        <OpenOnMobileButton terminalRuntimeId={terminalRuntimeId} />
      )}
      renderTerminal={(terminalRuntimeId) => (
        <>
          <RateLimitStopBar terminalRuntimeId={terminalRuntimeId} />
          <MobileControl
            terminalRuntimeId={terminalRuntimeId}
            renderTerminal={(remoteSize) => (
              <TerminalHost
                terminalRuntimeId={terminalRuntimeId}
                onUrlActivate={onUrlActivate}
                onPathLinkActivate={onPathLinkActivate}
                findExtraLinks={findExtraLinks}
                remoteSize={remoteSize}
              />
            )}
          />
        </>
      )}
      renderHome={() => (
        <TopicTerminalHome
          sessions={sessions}
          onSelectSession={setSelectedTerminalRuntimeId}
          onResumeSession={(sessionId) => {
            void startSession(() => invoke("sessions:resume", topicId, sessionId));
          }}
          onDetachSession={(sessionId) => {
            void runExclusive(async () => {
              await invoke("sessions:detach", topicId, sessionId);
            });
          }}
          onReorderSessions={reorderSessions}
          onCreateSession={(provider) => {
            void startSession(() => invoke("sessions:create", topicId, provider));
          }}
        />
      )}
    />
  );
}
