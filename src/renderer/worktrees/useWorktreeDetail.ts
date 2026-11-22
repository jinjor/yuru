import { useCallback, useMemo, useState } from "react";
import type { PrimarySessionListItem } from "../../shared/sessions";
import type { WorktreeDetail } from "../../shared/worktrees";
import { invoke } from "../utils/ipc";
import { useLive } from "../utils/useLive";

export interface WorktreeDetailStore {
  detail: WorktreeDetail;
  // 最初の値がまだ届いていない間は false。空の表示状態と「本当に何も無い」を
  // 区別したい所 (重い取得の起点など) がこれを見る。
  isLoaded: boolean;
  // session の開始・解除のように、結果を待ってから表示を切り替えたい操作のための読み直し。
  // 読み直した値が届いてから解決する。
  refresh: () => Promise<void>;
  // ホームとタブの並び替え。渡すのはこの worktree の全 primary session の key。
  reorderPrimarySessions: (agentSessionKeys: string[]) => void;
}

function emptyWorktreeDetail(worktreeId: string): WorktreeDetail {
  return {
    worktreeId,
    primarySessions: [],
    activeTerminalRuntimeIds: [],
    githubPullRequest: null,
  };
}

// この worktree の表示状態を購読する。並び替えは、書き込んで読み直した値が届くまで、
// ドロップした並びで描き続ける。
export function useWorktreeDetail(worktreeId: string): WorktreeDetailStore {
  const { value: liveDetail, refresh } = useLive("worktree:detail", worktreeId);
  const [pendingOrder, setPendingOrder] = useState<{ token: object; keys: string[] } | null>(null);

  const reorderPrimarySessions = useCallback(
    (agentSessionKeys: string[]): void => {
      const token = {};
      setPendingOrder({ token, keys: agentSessionKeys });
      // ドラッグ中に session が増減していた場合、並びは書かれない。どちらでも読み直した値に戻す。
      const settle = (): void => {
        void refresh().finally(() => {
          setPendingOrder((prev) => (prev?.token === token ? null : prev));
        });
      };
      invoke("worktreeSession:reorderPrimary", worktreeId, agentSessionKeys)
        .then(settle)
        .catch((error: unknown) => {
          // 書き込みの失敗は main が error center に残す。ここでは表示を実態に戻すだけ。
          console.error("Failed to reorder primary sessions.", error);
          settle();
        });
    },
    [refresh, worktreeId],
  );

  const emptyDetail = useMemo(() => emptyWorktreeDetail(worktreeId), [worktreeId]);
  const detail = useMemo(
    () =>
      liveDetail && pendingOrder
        ? {
            ...liveDetail,
            primarySessions: sortPrimarySessionsByKeys(
              liveDetail.primarySessions,
              pendingOrder.keys,
            ),
          }
        : liveDetail,
    [liveDetail, pendingOrder],
  );
  return {
    detail: detail ?? emptyDetail,
    isLoaded: detail !== undefined,
    refresh,
    reorderPrimarySessions,
  };
}

function sortPrimarySessionsByKeys(
  primarySessions: readonly PrimarySessionListItem[],
  agentSessionKeys: readonly string[],
): PrimarySessionListItem[] {
  const orderByKey = new Map(agentSessionKeys.map((key, index) => [key, index]));
  const toOrder = (session: PrimarySessionListItem): number =>
    (session.agentSessionKey === null ? undefined : orderByKey.get(session.agentSessionKey)) ??
    agentSessionKeys.length;
  return [...primarySessions].sort((a, b) => toOrder(a) - toOrder(b));
}
