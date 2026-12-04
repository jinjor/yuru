import type { Agents, WorktreeSessionHint } from "../agents/index.js";
import type { SessionProvider, SuggestedWorktreeSession } from "../../../shared/sessions.js";
import { toSessionKey } from "../../session-identity.js";
import { toWorktreePathKey } from "../../worktree-identity.js";

interface WorktreeSessionScore {
  provider: SessionProvider;
  agentSessionId: string;
  worktreePath: string;
  worktreeRank: number;
  cwd: string;
  timestamp: number;
}

async function loadStoredSessionSnapshots(agents: Agents) {
  return (await Promise.all(agents.list().map((agent) => agent.loadStoredSessions()))).flat();
}

export async function loadStoredSessionPreview(
  agents: Agents,
  provider: SessionProvider,
  agentSessionId: string,
): Promise<string | null> {
  return (await agents.get(provider).loadStoredSessionPreview(agentSessionId))?.lastMessage ?? null;
}

export async function loadSuggestedWorktreeSessions(
  agents: Agents,
  worktreePaths: readonly string[],
): Promise<Map<string, SuggestedWorktreeSession[]>> {
  const worktreePathByKey = new Map(
    worktreePaths.map((worktreePath) => [toWorktreePathKey(worktreePath), worktreePath]),
  );
  const suggestionsByWorktreePath = new Map<string, SuggestedWorktreeSession[]>();
  const snapshotsBySessionKey = new Map(
    (await loadStoredSessionSnapshots(agents)).map((snapshot) => [
      toSessionKey(snapshot.provider, snapshot.agentSessionId),
      { timestamp: snapshot.timestamp, cwd: snapshot.project },
    ]),
  );
  const hints = (
    await Promise.all(agents.list().map((agent) => agent.loadWorktreeSessionHints(worktreePaths)))
  )
    .flat()
    .flatMap((hint) => {
      const worktreePath = worktreePathByKey.get(toWorktreePathKey(hint.worktreePath));
      return worktreePath ? [{ ...hint, worktreePath }] : [];
    });

  for (const score of rankWorktreeSessionScores(hints, snapshotsBySessionKey)) {
    const suggestions = suggestionsByWorktreePath.get(score.worktreePath) ?? [];
    suggestions.push({
      provider: score.provider,
      agentSessionId: score.agentSessionId,
      cwd: score.cwd,
      timestamp: score.timestamp,
    });
    suggestionsByWorktreePath.set(score.worktreePath, suggestions);
  }

  return suggestionsByWorktreePath;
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
