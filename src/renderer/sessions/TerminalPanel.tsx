import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { StartedTerminalRuntime } from "../../shared/sessions";
import type { Result, UnexpectedError } from "../../shared/result";
import type { TerminalRuntimeId } from "../../shared/terminal-runtimes";
import { BookmarksButton } from "../bookmarks/BookmarksButton";
import { useErrorToast } from "../lib/ErrorToast";
import { invoke, subscribe } from "../lib/ipc";
import { PanelHeader } from "../lib/PanelHeader";
import { useLive } from "../lib/useLive";
import { RateLimitStopBar } from "./RateLimitStopBar";
import { MainTerminalHome, TopicTerminalHome } from "./TerminalHome";
import { type PathLinkPosition, TerminalHost } from "./TerminalHost";
import { type TerminalTab, TerminalTabs } from "./TerminalTabs";
import { sortSessionsByIds, toSessionOrder } from "./sessionOrder";
import styles from "./sessions.module.css";

type StartResult = Result<StartedTerminalRuntime, { kind: "already-starting" } | UnexpectedError>;

type PathLinkActivate = (
  targetPath: string,
  line: number | undefined,
  position: PathLinkPosition,
) => void;

// タブで選んだ runtime と、runtime の開始・終了の操作。選んだ runtime が生きている間だけ
// 表示し、fresh mount、ホーム選択、表示中の runtime の exit はすべてホームになる。生死は
// 購読している一覧から導くため、hidden 中の exit も漏れない (復帰時に取り直す)。
function useTerminalRuntimeSelection(liveTerminalRuntimeIds: readonly TerminalRuntimeId[]) {
  const showErrorToast = useErrorToast();
  const [selectedTerminalRuntimeId, setSelectedTerminalRuntimeId] =
    useState<TerminalRuntimeId | null>(null);
  const displayedTerminalRuntimeId =
    selectedTerminalRuntimeId && liveTerminalRuntimeIds.includes(selectedTerminalRuntimeId)
      ? selectedTerminalRuntimeId
      : null;

  // 開始・resume・detach の共通ガード。実行中は後続の操作を無視して、二重起動や開始と解除の
  // 競合を防ぐ。画面ごとに instance が訪問中ずっと生きているため、hidden 中に完了した結果も
  // 自分自身にしか届かず、別の画面の表示を引き戻さない。
  const isBusyRef = useRef(false);
  const runExclusive = useCallback(async (operation: () => Promise<void>): Promise<void> => {
    if (isBusyRef.current) {
      return;
    }
    isBusyRef.current = true;
    try {
      await operation();
    } finally {
      isBusyRef.current = false;
    }
  }, []);

  const startTerminalRuntime = useCallback(
    (start: () => Promise<StartResult>): Promise<void> =>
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
      }),
    [runExclusive, showErrorToast],
  );

  const killingTerminalRuntimeIdsRef = useRef(new Set<TerminalRuntimeId>());
  const killTerminalRuntime = useCallback(async (terminalRuntimeId: TerminalRuntimeId) => {
    if (killingTerminalRuntimeIdsRef.current.has(terminalRuntimeId)) {
      return;
    }
    killingTerminalRuntimeIdsRef.current.add(terminalRuntimeId);
    try {
      await invoke("terminalRuntimes:kill", terminalRuntimeId);
    } finally {
      killingTerminalRuntimeIdsRef.current.delete(terminalRuntimeId);
    }
  }, []);

  useEffect(() => {
    return subscribe("terminalRuntimes:exited", (exitedTerminalRuntimeId) => {
      setSelectedTerminalRuntimeId((prev) => (prev === exitedTerminalRuntimeId ? null : prev));
    });
  }, []);

  return useMemo(
    () => ({
      displayedTerminalRuntimeId,
      selectTerminalRuntime: setSelectedTerminalRuntimeId,
      runExclusive,
      startTerminalRuntime,
      killTerminalRuntime,
    }),
    [displayedTerminalRuntimeId, runExclusive, startTerminalRuntime, killTerminalRuntime],
  );
}

interface TerminalPanelProps {
  tabs: ReactNode;
  meta?: ReactNode;
  terminal: ReactNode;
}

function TerminalPanel({ tabs, meta, terminal }: TerminalPanelProps) {
  return (
    <section className={styles.terminalPanel} aria-label="Terminal panel">
      <PanelHeader className={styles.terminalBar}>
        {tabs}
        {meta && <div className={styles.terminalBarMeta}>{meta}</div>}
      </PanelHeader>
      {terminal}
    </section>
  );
}

interface TopicTerminalPanelProps {
  topicId: string;
  topicName: string;
  githubRepoSlug: string | null;
  onPathLinkActivate: PathLinkActivate;
  // Bookmarks の画像とファイルを開く。path は絶対パス。
  onOpenPath: (path: string) => void;
}

// topic のターミナルの欄。タブで session を切り替え、ホームから session を始める。
export function TopicTerminalPanel({
  topicId,
  topicName,
  githubRepoSlug,
  onPathLinkActivate,
  onOpenPath,
}: TopicTerminalPanelProps) {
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
            session,
          },
        ]
      : [],
  );
  const runtime = useTerminalRuntimeSelection(tabs.map((tab) => tab.terminalRuntimeId));

  // 渡すのはこの topic の全 session の ID。ドラッグ中に session が増減していた場合、並びは
  // 書かれない。どちらでも、返事が届いたら届いている並びに戻す。
  const reorderSessions = (sessionIds: string[]): void => {
    const token = {};
    setPendingOrder({ token, ids: sessionIds });
    void invoke("sessions:reorder", topicId, sessionIds).then(() => {
      setPendingOrder((prev) => (prev?.token === token ? null : prev));
    });
  };

  const { displayedTerminalRuntimeId } = runtime;
  return (
    <TerminalPanel
      tabs={
        <TerminalTabs
          tabs={tabs}
          selectedTerminalRuntimeId={displayedTerminalRuntimeId}
          onSelectTerminalRuntime={runtime.selectTerminalRuntime}
          onKillTerminalRuntime={(terminalRuntimeId) => {
            void runtime.killTerminalRuntime(terminalRuntimeId);
          }}
          onReorderSessionTabs={(tabSessionIds, movedSessionId) => {
            const sessionIds = (sessions ?? []).map((session) => session.sessionId);
            reorderSessions(toSessionOrder(sessionIds, tabSessionIds, movedSessionId));
          }}
        />
      }
      meta={<BookmarksButton topicId={topicId} topicName={topicName} onOpenPath={onOpenPath} />}
      terminal={
        displayedTerminalRuntimeId ? (
          <Fragment key={displayedTerminalRuntimeId}>
            <RateLimitStopBar terminalRuntimeId={displayedTerminalRuntimeId} />
            <TerminalHost
              bookmarkTopicId={topicId}
              currentGitHubRepoSlug={githubRepoSlug}
              onPathLinkActivate={onPathLinkActivate}
              terminalRuntimeId={displayedTerminalRuntimeId}
            />
          </Fragment>
        ) : (
          <TopicTerminalHome
            sessions={sessions}
            onSelectSession={runtime.selectTerminalRuntime}
            onResumeSession={(sessionId) => {
              void runtime.startTerminalRuntime(() =>
                invoke("sessions:resume", topicId, sessionId),
              );
            }}
            onDetachSession={(sessionId) => {
              // 返事が届いた時点で、一覧から session はもう消えている。返事を待つ間はガードを
              // 外さず、古い Resume / Detach への再操作を無視する。
              void runtime.runExclusive(async () => {
                await invoke("sessions:detach", topicId, sessionId);
              });
            }}
            onReorderSessions={reorderSessions}
            onCreateSession={(provider) => {
              void runtime.startTerminalRuntime(() => invoke("sessions:create", topicId, provider));
            }}
          />
        )
      }
    />
  );
}

interface MainTerminalPanelProps {
  repoId: string;
  githubRepoSlug: string | null;
  onPathLinkActivate: PathLinkActivate;
}

const noTerminals: TerminalRuntimeId[] = [];

// main のターミナルの欄。repo のルートで開いた素のターミナルをタブで切り替える。
export function MainTerminalPanel({
  repoId,
  githubRepoSlug,
  onPathLinkActivate,
}: MainTerminalPanelProps) {
  const liveTerminals = useLive("sessions:mainTerminals", repoId).value;
  const terminals = liveTerminals ?? noTerminals;
  const runtime = useTerminalRuntimeSelection(terminals);
  const { displayedTerminalRuntimeId, selectTerminalRuntime, startTerminalRuntime } = runtime;

  // 初めて開いたとき、ターミナルが無ければ 1 つ開き、あれば先頭を出す。全部閉じた後に
  // 自動で開き直すことはせず、Home の Open Terminal から開く。
  const openedOnceRef = useRef(false);
  useEffect(() => {
    if (liveTerminals === undefined || openedOnceRef.current) {
      return;
    }
    openedOnceRef.current = true;
    if (liveTerminals.length > 0) {
      selectTerminalRuntime(liveTerminals[0]);
      return;
    }
    void startTerminalRuntime(() => invoke("sessions:openMainTerminal", repoId));
  }, [liveTerminals, repoId, selectTerminalRuntime, startTerminalRuntime]);

  return (
    <TerminalPanel
      tabs={
        <TerminalTabs
          tabs={terminals.map((terminalRuntimeId) => ({
            terminalRuntimeId,
            label: "Terminal",
            session: null,
          }))}
          selectedTerminalRuntimeId={displayedTerminalRuntimeId}
          onSelectTerminalRuntime={selectTerminalRuntime}
          onKillTerminalRuntime={(terminalRuntimeId) => {
            void runtime.killTerminalRuntime(terminalRuntimeId);
          }}
        />
      }
      terminal={
        displayedTerminalRuntimeId ? (
          <TerminalHost
            key={displayedTerminalRuntimeId}
            bookmarkTopicId={null}
            currentGitHubRepoSlug={githubRepoSlug}
            onPathLinkActivate={onPathLinkActivate}
            terminalRuntimeId={displayedTerminalRuntimeId}
          />
        ) : (
          <MainTerminalHome
            onOpenTerminal={() => {
              void startTerminalRuntime(() => invoke("sessions:openMainTerminal", repoId));
            }}
          />
        )
      }
    />
  );
}
