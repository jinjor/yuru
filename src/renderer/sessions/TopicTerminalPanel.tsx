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

// topic のターミナルの欄。タブで session を切り替え、ホームから session を始める。
export function TopicTerminalPanel({
  topicId,
  onUrlActivate,
  onPathLinkActivate,
  findExtraLinks,
}: TopicTerminalPanelProps) {
  const showErrorToast = useErrorToast();
  const liveSessions = useLive("sessions:topicSessions", topicId).value?.sessions;
  // 並び替えた session の並び。書き込みの返事が届くまで、タブとホームの両方で届いている
  // 並びの代わりに描く。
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

  // 開始・resume・detach の共通ガード。実行中は後続の操作を無視して、二重起動や開始と解除の
  // 競合を防ぐ。画面ごとに instance が訪問中ずっと生きているため、hidden 中に完了した結果も
  // 自分自身にしか届かず、別の画面の表示を引き戻さない。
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
      // 返事が届いた時点で、購読している一覧はもう新しい runtime を含んでいる。
      setSelectedTerminalRuntimeId(result.data.terminalRuntimeId);
    });

  // 渡すのはこの topic の全 session の ID。ドラッグ中に session が増減していた場合、並びは
  // 書かれない。どちらでも、返事が届いたら届いている並びに戻す。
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
      renderTerminal={(terminalRuntimeId) => (
        <>
          <RateLimitStopBar terminalRuntimeId={terminalRuntimeId} />
          <TerminalHost
            terminalRuntimeId={terminalRuntimeId}
            onUrlActivate={onUrlActivate}
            onPathLinkActivate={onPathLinkActivate}
            findExtraLinks={findExtraLinks}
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
            // 返事が届いた時点で、一覧から session はもう消えている。返事を待つ間はガードを
            // 外さず、古い Resume / Detach への再操作を無視する。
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
