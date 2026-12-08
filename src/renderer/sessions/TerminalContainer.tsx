import { useCallback, useEffect, useRef, useState } from "react";
import type { InvokeResult } from "../../shared/ipc";
import type { RateLimitStop, TerminalRuntimeId } from "../../shared/sessions";
import type { WorktreeListItem } from "../../shared/worktrees";
import type { ErrorToastProps } from "../lib/ErrorToast";
import { invoke, subscribe } from "../lib/ipc";
import { useLive } from "../lib/useLive";
import { RateLimitStopBar } from "./RateLimitStopBar";
import { TerminalBar } from "./TerminalBar";
import { TerminalHome } from "./TerminalHome";
import { TerminalPanel } from "./TerminalPanel";
import { sortPrimarySessionsByKeys } from "./primarySessionOrder";

interface TerminalContainerProps {
  worktree: WorktreeListItem;
  githubRepoSlug: string | null;
  // ペインの配置。変わったら、ターミナルを枠の大きさに合わせ直す。
  isPreviewOpen: boolean;
  changesPanelWidth: number;
  previewRatio: number;
  onError: (error: ErrorToastProps["error"]) => void;
  onPathLinkActivate: (targetPath: string, line?: number) => void;
}

const noRateLimitStops: RateLimitStop[] = [];

// worktree のターミナルの欄。タブの下で、選んだ runtime のターミナルとホームを切り替える。
export function TerminalContainer({
  worktree,
  githubRepoSlug,
  isPreviewOpen,
  changesPanelWidth,
  previewRatio,
  onError,
  onPathLinkActivate,
}: TerminalContainerProps) {
  const { worktreeId } = worktree;
  const worktreeSessions = useLive("sessions:worktreeSessions", worktreeId).value;
  // 並び替えた primary session の並び。書き込みの返事が届くまで、タブとホームの両方で
  // 届いている並びの代わりに描く。
  const [pendingOrder, setPendingOrder] = useState<{ token: object; keys: string[] } | null>(null);
  const displayedWorktreeSessions =
    worktreeSessions && pendingOrder
      ? {
          ...worktreeSessions,
          primarySessions: sortPrimarySessionsByKeys(
            worktreeSessions.primarySessions,
            pendingOrder.keys,
          ),
        }
      : worktreeSessions;
  // この worktree で明示的に選んだ terminal runtime。null はホームを表す。
  const [selectedTerminalRuntimeId, setSelectedTerminalRuntimeId] =
    useState<TerminalRuntimeId | null>(null);
  // 選択した runtime が生きている間だけ表示する。fresh mount、ホーム選択、表示中 runtime
  // の exit はすべてホームになる。生死は取得した表示状態から導出するため、hidden 中の
  // exit も漏れない (復帰時に取り直す)。
  const displayedTerminalRuntimeId =
    selectedTerminalRuntimeId &&
    displayedWorktreeSessions?.activeTerminalRuntimeIds.includes(selectedTerminalRuntimeId)
      ? selectedTerminalRuntimeId
      : null;
  // 表示中の session が rate limit で止まっているときだけ帯を出す。
  const rateLimitStops = useLive("sessions:rateLimitStops").value ?? noRateLimitStops;
  const displayedRateLimitStop =
    rateLimitStops.find((stop) => stop.terminalRuntimeId === displayedTerminalRuntimeId) ?? null;

  // 渡すのはこの worktree の全 primary session の key。ドラッグ中に session が増減していた
  // 場合、並びは書かれない。どちらでも、返事が届いたら届いている並びに戻す。
  const reorderPrimarySessions = (agentSessionKeys: string[]): void => {
    const token = {};
    setPendingOrder({ token, keys: agentSessionKeys });
    const settle = (): void => {
      setPendingOrder((prev) => (prev?.token === token ? null : prev));
    };
    invoke("sessions:reorderPrimary", worktreeId, agentSessionKeys)
      .then(settle)
      .catch((error: unknown) => {
        // 書き込みの失敗は main が error center に残す。ここでは表示を実態に戻すだけ。
        console.error("Failed to reorder primary sessions.", error);
        settle();
      });
  };

  // resume / promote / 新規 session / standalone terminal 開始 / detach の共通ガード。
  // 実行中は後続の session 操作を無視して、二重起動や開始と解除の競合を防ぐ。
  // worktree ごとに instance が worktree の訪問中ずっと生きているため、hidden 中に完了した
  // 結果も自分自身にしか届かず、別の worktree の表示を引き戻さない。
  const isStartingRef = useRef(false);
  const startTerminalRuntime = useCallback(
    async (
      start: () => Promise<
        InvokeResult<
          | "sessions:create"
          | "sessions:resumePrimary"
          | "sessions:resumeSuggested"
          | "sessions:openTerminal"
        >
      >,
    ): Promise<void> => {
      if (isStartingRef.current) {
        return;
      }
      isStartingRef.current = true;
      try {
        const result = await start();
        if (!result.ok) {
          onError(result.error);
          return;
        }
        // 返事が届いた時点で、表示状態はもう新しい runtime を含んでいる。返事を待つ間は
        // ガードを外さず、その間の再クリックを無視して二重起動を防ぐ。
        setSelectedTerminalRuntimeId(result.data.terminalRuntimeId);
      } finally {
        isStartingRef.current = false;
      }
    },
    [onError],
  );

  const detachPrimarySession = useCallback(
    async (agentSessionKey: string): Promise<void> => {
      if (isStartingRef.current) {
        return;
      }
      isStartingRef.current = true;
      try {
        // 返事が届いた時点で、表示状態から primary はもう消えていて、Terminal は既存 / 新規
        // session の選択肢に切り替わっている。返事を待つ間はガードを外さず、古い Resume /
        // Detach への再操作を無視する。
        await invoke("sessions:detachPrimary", worktreeId, agentSessionKey);
      } finally {
        isStartingRef.current = false;
      }
    },
    [worktreeId],
  );

  const killingTerminalRuntimeIdsRef = useRef(new Set<TerminalRuntimeId>());
  const killTerminalRuntime = useCallback(async (terminalRuntimeId: TerminalRuntimeId) => {
    if (killingTerminalRuntimeIdsRef.current.has(terminalRuntimeId)) {
      return;
    }
    killingTerminalRuntimeIdsRef.current.add(terminalRuntimeId);
    try {
      await invoke("sessions:killTerminalRuntime", terminalRuntimeId);
    } catch (error) {
      console.error("Failed to kill terminal runtime.", error);
    } finally {
      killingTerminalRuntimeIdsRef.current.delete(terminalRuntimeId);
    }
  }, []);

  useEffect(() => {
    return subscribe("sessions:terminalRuntimeExited", (exitedTerminalRuntimeId) => {
      setSelectedTerminalRuntimeId((prev) => (prev === exitedTerminalRuntimeId ? null : prev));
    });
  }, []);

  // main worktree は選択しただけで standalone terminal を開く (生きている runtime の再利用は
  // openWorktreeTerminal の IPC 側が行う)。terminal の exit 後に自動で開き直すことはせず、
  // session start surface の Open Terminal から開く。
  const isMainWorktree = worktree.isMainWorktree === true;
  useEffect(() => {
    if (!isMainWorktree) {
      return;
    }
    void startTerminalRuntime(() => invoke("sessions:openTerminal", worktreeId));
  }, [isMainWorktree, startTerminalRuntime, worktreeId]);

  return (
    <main className="terminal-container">
      <TerminalBar
        currentBranch={worktree.branch}
        worktreeSessions={displayedWorktreeSessions}
        worktreeId={worktreeId}
        selectedTerminalRuntimeId={displayedTerminalRuntimeId}
        onKillTerminalRuntime={(terminalRuntimeId) => {
          void killTerminalRuntime(terminalRuntimeId);
        }}
        onReorderPrimarySessions={reorderPrimarySessions}
        onSelectTerminalRuntime={setSelectedTerminalRuntimeId}
      />
      {displayedRateLimitStop && (
        <RateLimitStopBar
          stop={displayedRateLimitStop}
          onContinueWhenResetChange={(continueWhenReset) => {
            void invoke(
              "sessions:setContinueWhenRateLimitResets",
              displayedRateLimitStop.terminalRuntimeId,
              continueWhenReset,
            );
          }}
        />
      )}
      {displayedTerminalRuntimeId ? (
        <TerminalPanel
          key={displayedTerminalRuntimeId}
          changesPanelWidth={changesPanelWidth}
          currentGitHubRepoSlug={githubRepoSlug}
          isPreviewOpen={isPreviewOpen}
          onPathLinkActivate={onPathLinkActivate}
          previewRatio={previewRatio}
          terminalRuntimeId={displayedTerminalRuntimeId}
          worktreeId={worktreeId}
        />
      ) : (
        <TerminalHome
          isMainWorktree={isMainWorktree}
          primarySessions={displayedWorktreeSessions?.primarySessions}
          worktreeId={worktreeId}
          onSelectPrimarySession={setSelectedTerminalRuntimeId}
          onResumePrimarySession={(agentSessionKey) => {
            void startTerminalRuntime(() =>
              invoke("sessions:resumePrimary", worktreeId, agentSessionKey),
            );
          }}
          onDetachPrimarySession={(agentSessionKey) => {
            void detachPrimarySession(agentSessionKey);
          }}
          onReorderPrimarySessions={reorderPrimarySessions}
          onResumeSuggestedSession={(agentSessionKey) => {
            void startTerminalRuntime(() =>
              invoke("sessions:resumeSuggested", worktreeId, agentSessionKey),
            );
          }}
          onCreateSessionForWorktree={(provider) => {
            void startTerminalRuntime(() => invoke("sessions:create", worktreeId, provider));
          }}
          onOpenWorktreeTerminal={() => {
            void startTerminalRuntime(() => invoke("sessions:openTerminal", worktreeId));
          }}
        />
      )}
    </main>
  );
}
