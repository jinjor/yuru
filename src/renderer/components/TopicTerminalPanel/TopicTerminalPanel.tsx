import { useRef, useState } from "react";
import { Terminal as TerminalIcon } from "lucide-react";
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

function sortByIds<T>(
  items: readonly T[],
  getId: (item: T) => string,
  ids: readonly string[],
): T[] {
  const orderById = new Map(ids.map((id, index) => [id, index]));
  const getSortOrder = (item: T): number => orderById.get(getId(item)) ?? ids.length;
  return [...items].sort((a, b) => getSortOrder(a) - getSortOrder(b));
}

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
  const live = useLive("sessions:topicSessions", topicId).value;
  const [pendingReorder, setPendingReorder] = useState<{
    target: "sessions" | "tabs";
    token: object;
    ids: string[];
  } | null>(null);
  const sessions =
    live &&
    (pendingReorder?.target === "sessions"
      ? sortByIds(live.sessions, (session) => session.sessionId, pendingReorder.ids)
      : live.sessions);
  const sessionTabs: TerminalTab[] = (sessions ?? []).flatMap((session) =>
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
          },
        ]
      : [],
  );
  const shellTabs: TerminalTab[] = (live?.terminals ?? []).map(({ terminalRuntimeId, number }) => ({
    terminalRuntimeId,
    label: `Terminal ${number}`,
    leading: <TerminalIcon size={13} strokeWidth={2} aria-hidden="true" />,
  }));
  const tabOrder =
    pendingReorder?.target === "tabs" ? pendingReorder.ids : (live?.tabRuntimeIds ?? []);
  const tabs = sortByIds([...sessionTabs, ...shellTabs], (tab) => tab.terminalRuntimeId, tabOrder);

  const [selection, setSelection] = useState<TerminalSelection>({ kind: "initial" });
  if (selection.kind === "initial" && live !== undefined) {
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

  const startRuntime = (start: () => Promise<StartResult>): Promise<void> =>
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

  const reorder = (target: "sessions" | "tabs", ids: string[]): void => {
    const token = {};
    setPendingReorder({ target, token, ids });
    const request =
      target === "tabs"
        ? invoke("sessions:reorderTabs", topicId, ids)
        : invoke("sessions:reorder", topicId, ids);
    void request.then(() => {
      setPendingReorder((prev) => (prev?.token === token ? null : prev));
    });
  };

  return (
    <TerminalPanel
      tabs={tabs}
      selectedTerminalRuntimeId={selectedTerminalRuntimeId}
      onSelectTerminalRuntime={selectTerminalRuntime}
      onReorderTabs={(ids) => reorder("tabs", ids)}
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
            void startRuntime(() => invoke("sessions:resume", topicId, sessionId));
          }}
          onDetachSession={(sessionId) => {
            void runExclusive(async () => {
              await invoke("sessions:detach", topicId, sessionId);
            });
          }}
          onReorderSessions={(ids) => reorder("sessions", ids)}
          onCreateSession={(provider) => {
            void startRuntime(() => invoke("sessions:create", topicId, provider));
          }}
          onOpenTerminal={() => {
            void startRuntime(() => invoke("sessions:openTerminal", topicId));
          }}
        />
      )}
    />
  );
}
