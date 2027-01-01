import { useRef, useState } from "react";
import type { Result, UnexpectedError } from "../../../shared/result";
import type { StartedTerminalRuntime } from "../../../shared/sessions";
import type { TerminalRuntimeId } from "../../../shared/terminal-runtimes";
import { useErrorToast } from "../../lib/ErrorToast";
import { invoke } from "../../lib/ipc";
import { useLive } from "../../lib/useLive";
import { TerminalHost, type TerminalLinkPosition } from "../TerminalHost";
import { MobileControl } from "./MobileControl";
import { OpenOnMobileButton } from "./OpenOnMobileButton";
import { TerminalPanel, type TerminalTab } from "../TerminalPanel";
import { RateLimitStopBar } from "./RateLimitStopBar";
import { SessionProviderDot } from "../SessionProviderDot";
import { TopicTerminalHome } from "./TopicTerminalHome";
import { sortSessionsByIds, reorderSessionsByTabDrop } from "./sessionOrder";

type StartResult = Result<StartedTerminalRuntime, { kind: "already-starting" } | UnexpectedError>;

type TerminalSelection =
  | { kind: "initial" }
  | { kind: "home" }
  | { kind: "terminal"; terminalRuntimeId: TerminalRuntimeId };

function updateTerminalSelection(
  prev: TerminalSelection,
  terminalRuntimeId: TerminalRuntimeId | null,
): TerminalSelection {
  if (terminalRuntimeId === null) {
    return prev.kind === "home" ? prev : { kind: "home" };
  }
  return prev.kind === "terminal" && prev.terminalRuntimeId === terminalRuntimeId
    ? prev
    : { kind: "terminal", terminalRuntimeId };
}

interface TopicTerminalPanelProps {
  topicId: string;
  onUrlActivate: (url: string) => void;
  onPathLinkActivate: (
    path: string,
    line: number | undefined,
    position: TerminalLinkPosition,
  ) => void;
  githubRepoSlug: string | null;
}

export function TopicTerminalPanel({
  topicId,
  onUrlActivate,
  onPathLinkActivate,
  githubRepoSlug,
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

  const [selection, setSelection] = useState<TerminalSelection>({ kind: "initial" });
  if (selection.kind === "initial" && liveSessions !== undefined) {
    setSelection(updateTerminalSelection(selection, tabs[0]?.terminalRuntimeId ?? null));
  }
  const selectedTerminalRuntimeId =
    selection.kind === "terminal" ? selection.terminalRuntimeId : null;

  const selectTerminalRuntime = (terminalRuntimeId: TerminalRuntimeId | null): void => {
    setSelection((prev) => updateTerminalSelection(prev, terminalRuntimeId));
  };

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
      selectTerminalRuntime(result.data.terminalRuntimeId);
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
      onSelectTerminalRuntime={selectTerminalRuntime}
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
                githubRepoSlug={githubRepoSlug}
                remoteSize={remoteSize}
              />
            )}
          />
        </>
      )}
      renderHome={() => (
        <TopicTerminalHome
          sessions={sessions}
          onSelectSession={selectTerminalRuntime}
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
