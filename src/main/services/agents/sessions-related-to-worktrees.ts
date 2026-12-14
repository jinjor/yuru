import type { Agent } from "./agent.js";
import type { WorktreeSessionHint } from "./session-detection.js";
import type { AgentId } from "../../../shared/agents.js";
import { toSessionKey } from "../../session-identity.js";
import { toWorktreePathKey } from "../../worktree-identity.js";

// worktree に関係するセッション。cwd はセッションが作られた場所 (agent が記録している場所) で、
// セッションを再開するときに使う。
export interface SessionRelatedToWorktree {
  provider: AgentId;
  agentSessionId: string;
  cwd: string;
  timestamp: number;
}

interface WorktreeSessionScore {
  provider: AgentId;
  agentSessionId: string;
  worktreePath: string;
  worktreeRank: number;
  cwd: string;
  timestamp: number;
}

async function loadStoredSessionSnapshots(agents: readonly Agent[]) {
  return (await Promise.all(agents.map((agent) => agent.loadStoredSessions()))).flat();
}

// worktree ごとの、それに関係するセッション。作業ディレクトリが worktree の中にあるか、会話の中で
// worktree のパスに触れているもの。関係が強い順に並べる。
export async function findSessionsRelatedToWorktrees(
  agents: readonly Agent[],
  worktreePaths: readonly string[],
): Promise<Map<string, SessionRelatedToWorktree[]>> {
  const worktreePathByKey = new Map(
    worktreePaths.map((worktreePath) => [toWorktreePathKey(worktreePath), worktreePath]),
  );
  const sessionsByWorktreePath = new Map<string, SessionRelatedToWorktree[]>();
  const snapshotsBySessionKey = new Map(
    (await loadStoredSessionSnapshots(agents)).map((snapshot) => [
      toSessionKey(snapshot.provider, snapshot.agentSessionId),
      { timestamp: snapshot.timestamp, cwd: snapshot.project },
    ]),
  );
  const hints = (
    await Promise.all(agents.map((agent) => agent.loadWorktreeSessionHints(worktreePaths)))
  )
    .flat()
    .flatMap((hint) => {
      const worktreePath = worktreePathByKey.get(toWorktreePathKey(hint.worktreePath));
      return worktreePath ? [{ ...hint, worktreePath }] : [];
    });

  for (const score of rankWorktreeSessionScores(hints, snapshotsBySessionKey)) {
    const sessions = sessionsByWorktreePath.get(score.worktreePath) ?? [];
    sessions.push({
      provider: score.provider,
      agentSessionId: score.agentSessionId,
      cwd: score.cwd,
      timestamp: score.timestamp,
    });
    sessionsByWorktreePath.set(score.worktreePath, sessions);
  }

  return sessionsByWorktreePath;
}

function rankWorktreeSessionScores(
  hints: readonly WorktreeSessionHint[],
  snapshotsBySessionKey: ReadonlyMap<string, { timestamp: number; cwd: string }>,
): WorktreeSessionScore[] {
  const scoresByKey = new Map<string, WorktreeSessionScore>();

  for (const hint of hints) {
    const sessionKey = toSessionKey(hint.provider, hint.agentSessionId);
    const scoreKey = `${sessionKey}:${hint.worktreePath}`;
    const snapshot = snapshotsBySessionKey.get(sessionKey);
    const nextScore: WorktreeSessionScore = {
      provider: hint.provider,
      agentSessionId: hint.agentSessionId,
      worktreePath: hint.worktreePath,
      worktreeRank: hint.worktreeRank,
      // Sessions without a snapshot have no resumable store entry; fall back to
      // the detected worktree so the type stays a plain string.
      cwd: snapshot?.cwd ?? hint.worktreePath,
      timestamp: snapshot?.timestamp ?? 0,
    };
    const existingScore = scoresByKey.get(scoreKey);
    if (!existingScore || compareWorktreeSessionScores(nextScore, existingScore) < 0) {
      scoresByKey.set(scoreKey, nextScore);
    }
  }

  return Array.from(scoresByKey.values()).sort(compareWorktreeSessionScores);
}

function compareWorktreeSessionScores(a: WorktreeSessionScore, b: WorktreeSessionScore): number {
  const worktreePathOrder = a.worktreePath.localeCompare(b.worktreePath);
  if (worktreePathOrder !== 0) {
    return worktreePathOrder;
  }
  const worktreeRankOrder = a.worktreeRank - b.worktreeRank;
  if (worktreeRankOrder !== 0) {
    return worktreeRankOrder;
  }
  const providerOrder = a.provider.localeCompare(b.provider);
  if (providerOrder !== 0) {
    return providerOrder;
  }
  return a.agentSessionId.localeCompare(b.agentSessionId);
}
