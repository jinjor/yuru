import { randomUUID } from "crypto";
import path from "path";
import type {
  TopicCloseTarget,
  TopicNameError,
  TopicPathTarget,
  TopicPullRequestCounts,
  TopicWorktree,
  WorkspaceSelection,
  WorkspaceState,
} from "../../../shared/workspace.js";
import type { RepoListItem } from "../../../shared/worktrees.js";
import type { Result } from "../../../shared/result.js";
import { isWorktreeDirty } from "../../infra/git/worktree.js";
import { fail, ok } from "../../result.js";
import type { Agents } from "../agents/index.js";
import type { Errors } from "../errors/index.js";
import type { Repos } from "../repos/index.js";
import type { Worktrees } from "../worktrees/index.js";
import { resolveTopicPathTarget } from "./path-target.js";
import {
  loadWorkspace,
  updateWorkspace,
  type StoredTopic,
  type StoredTopicSession,
} from "./store.js";
import {
  findStoredTopic,
  linkStoredWorktree,
  removeStoredTopic,
  removeUnresolvedStoredSessions,
  reorderStoredTopics,
  unlinkStoredWorktree,
} from "./topic-records.js";
import { toTopicWorktrees } from "./topic-worktrees.js";
import { UnlinkedWorktreeMonitor } from "./unlinked-worktree-monitor.js";

interface WorkspaceDependencies {
  // topic の顔ぶれ・名前・並び・紐づく worktree が変わった。
  workspaceChanged(): Promise<void>;
}

// topic に結びつくものを持つ service が、topic を閉じるときに受ける知らせ。
interface TopicCloseListener {
  // worktree を消す前に呼ぶ。topic の session の runtime を止める。
  stopProcesses?: (topicId: string) => Promise<void>;
  // 閉じ終えた。topic に結びつく記録を片付ける。
  onClosed?: (topicId: string) => void;
}

interface WorkspaceServices {
  repos: Repos;
  worktrees: Worktrees;
  agents: Agents;
  errors: Errors;
}

// Repo ごとの topic と、topic の session・worktree の記録。session の runtime は Sessions、
// worktree の Git の操作は Worktrees が持つ。
export class Workspace {
  private readonly dependencies: WorkspaceDependencies;
  private readonly services: WorkspaceServices;
  private readonly closeListeners: TopicCloseListener[] = [];
  private readonly unlinkedWorktreeMonitor: UnlinkedWorktreeMonitor;

  constructor(dependencies: WorkspaceDependencies, services: WorkspaceServices) {
    this.dependencies = dependencies;
    this.services = services;
    this.unlinkedWorktreeMonitor = new UnlinkedWorktreeMonitor({
      loadTopics: () => loadWorkspace().topics,
      linkCreatedWorktree: (topicId, worktreePath) => {
        this.linkWorktree(topicId, worktreePath, true);
      },
      findRelatedSessions: (worktreePaths) =>
        services.agents.findSessionsRelatedToWorktrees(worktreePaths),
      recordUnlinked: (worktree) => {
        services.errors.recordAppWarning({
          code: "unknown",
          message: `Worktree "${worktree.name}" is not linked to any topic.`,
          detail: worktree.worktreePath,
        });
      },
      recordFailure: (error) => {
        services.errors.recordAppWarning(services.errors.toAppError(error));
      },
    });
    services.worktrees.addRepoListListener((repoList) => {
      this.unlinkedWorktreeMonitor.observeRepoList(repoList);
      void this.dependencies.workspaceChanged();
    });
    services.worktrees.addRemovalListener({
      onRemoved: (_worktreeId, worktreePath) => {
        if (
          updateWorkspace((workspace) =>
            unlinkStoredWorktree(workspace, path.resolve(worktreePath)),
          )
        ) {
          void this.dependencies.workspaceChanged();
        }
      },
    });
  }

  addTopicCloseListener(listener: TopicCloseListener): void {
    this.closeListeners.push(listener);
  }

  // 登録されている repo の topic と、最後に選んでいたもの。
  getWorkspaceState(): WorkspaceState {
    const repoIds = new Set(this.services.repos.listRepos().map((repo) => repo.id));
    const workspace = loadWorkspace();
    return {
      topics: workspace.topics
        .filter((topic) => repoIds.has(topic.repoId))
        .map((topic) => ({
          topicId: topic.id,
          repoId: topic.repoId,
          name: topic.name,
          selectedWorktreeId: topic.selectedWorktreeId,
        })),
      selection: workspace.selection,
    };
  }

  findTopic(topicId: string): StoredTopic | null {
    return findStoredTopic(loadWorkspace(), topicId);
  }

  // 新しい topic を repo の先頭に作る。選ぶかは画面が決める。
  async createTopic(
    repoId: string,
    name: string,
  ): Promise<Result<{ topicId: string }, TopicNameError>> {
    const trimmed = name.trim();
    if (!trimmed) {
      return fail({ kind: "empty-name" });
    }
    if (!this.services.repos.findById(repoId)) {
      throw new Error("This repository is no longer registered in Yuru.");
    }
    const topicId = randomUUID();
    updateWorkspace((workspace) => {
      workspace.topics.unshift({
        id: topicId,
        repoId,
        name: trimmed,
        sessions: [],
        worktrees: [],
        selectedWorktreeId: null,
      });
      return true;
    });
    await this.dependencies.workspaceChanged();
    return ok({ topicId });
  }

  async renameTopic(topicId: string, name: string): Promise<Result<void, TopicNameError>> {
    const trimmed = name.trim();
    if (!trimmed) {
      return fail({ kind: "empty-name" });
    }
    const found = updateWorkspace((workspace) => {
      const topic = findStoredTopic(workspace, topicId);
      if (topic) {
        topic.name = trimmed;
      }
      return topic !== null;
    });
    if (!found) {
      return fail({ kind: "topic-not-found" });
    }
    await this.dependencies.workspaceChanged();
    return ok(undefined);
  }

  // 並び替えは renderer が持っている、その repo の全 topic を順に送る。食い違えば一覧が古かった
  // ので書かない。renderer は今の並びに戻す。
  async reorderTopics(repoId: string, topicIds: string[]): Promise<void> {
    updateWorkspace((workspace) => reorderStoredTopics(workspace, repoId, topicIds));
    await this.dependencies.workspaceChanged();
  }

  // 最後に選んでいたもの。再起動したときに選び直すためだけに使うので、画面には知らせない。
  saveWorkspaceSelection(selection: WorkspaceSelection): void {
    updateWorkspace((workspace) => {
      workspace.selection = selection;
      return true;
    });
  }

  saveSelectedWorktree(topicId: string, worktreeId: string): void {
    updateWorkspace((workspace) => {
      const topic = findStoredTopic(workspace, topicId);
      if (topic) {
        topic.selectedWorktreeId = worktreeId;
      }
      return topic !== null;
    });
  }

  async listTopicWorktrees(topicId: string): Promise<TopicWorktree[]> {
    const topic = this.findTopic(topicId);
    return topic ? toTopicWorktrees(topic, await this.loadRepoList()) : [];
  }

  // topic の worktree の PR を状態ごとに数える。repo のルート (main) の PR は数えない。
  async countTopicPullRequests(topicId: string): Promise<TopicPullRequestCounts> {
    const counts: TopicPullRequestCounts = { open: 0, draft: 0, merged: 0, closed: 0 };
    for (const worktree of await this.listTopicWorktrees(topicId)) {
      const pullRequest = worktree.isMain
        ? null
        : this.services.worktrees.getPullRequest(worktree.worktreeId);
      if (pullRequest) {
        counts[pullRequest.state] += 1;
      }
    }
    return counts;
  }

  async resolveTopicPath(topicId: string, rawPath: string): Promise<TopicPathTarget | null> {
    return resolveTopicPathTarget(await this.listTopicWorktrees(topicId), rawPath);
  }

  // topic を閉じると消える worktree。topic の session が作り、ほかの topic が使っていないもの。
  async listTopicCloseTargets(topicId: string): Promise<TopicCloseTarget[]> {
    const sharedPaths = new Set(
      loadWorkspace()
        .topics.filter((topic) => topic.id !== topicId)
        .flatMap((topic) => topic.worktrees.map((worktree) => worktree.worktreePath)),
    );
    const targets = (await this.listTopicWorktrees(topicId)).filter(
      (worktree) =>
        worktree.createdByTopic &&
        !worktree.isMain &&
        !sharedPaths.has(path.resolve(worktree.worktreePath)),
    );
    return Promise.all(
      targets.map(async (worktree) => ({
        worktreeId: worktree.worktreeId,
        label: worktree.label,
        worktreePath: worktree.worktreePath,
        dirty: await isWorktreeDirty(worktree.worktreePath),
      })),
    );
  }

  // topic を閉じる。runtime を止めてから、topic の session が作った worktree を未コミットの変更ごと
  // 消す。消せなかった worktree は Errors に残り、どの topic にも紐づかない worktree として残る。
  async closeTopic(topicId: string): Promise<void> {
    const targets = await this.listTopicCloseTargets(topicId);
    await Promise.all(this.closeListeners.map((listener) => listener.stopProcesses?.(topicId)));
    for (const target of targets) {
      // 消せなかった理由は Worktrees が Errors に残す。想定外の失敗も残して、topic は閉じる。
      try {
        await this.services.worktrees.executeRemoval(target.worktreeId, true);
      } catch (error) {
        this.services.errors.recordAppError(this.services.errors.toAppError(error));
      }
    }
    updateWorkspace((workspace) => removeStoredTopic(workspace, topicId));
    for (const listener of this.closeListeners) {
      listener.onClosed?.(topicId);
    }
    await this.dependencies.workspaceChanged();
  }

  // yuru CLI から作る worktree。topic の session の端末から作ったなら、その topic の session が
  // 作った worktree として紐づける。一覧を読み直すのは紐づけた後にし、紐づいていない worktree と
  // して見えないようにする。
  async createWorktreeFromApi(
    topicId: string | null,
    repoPath: string,
    branchName: string,
  ): Promise<Result<{ worktreePath: string; branchName: string }, { message: string }>> {
    const result = await this.services.worktrees.createForRepoPath(repoPath, branchName);
    if (result.ok && topicId !== null) {
      this.linkWorktree(topicId, result.data.worktreePath, true);
    }
    await this.services.worktrees.refreshRepoList();
    return result;
  }

  // worktree を topic に紐づける。topic の repo の main は最初から紐づいている。
  linkWorktree(topicId: string, worktreePath: string, createdByTopic: boolean): void {
    const key = path.resolve(worktreePath);
    const changed = updateWorkspace((workspace) => {
      const topic = findStoredTopic(workspace, topicId);
      const repoPath = topic ? this.services.repos.findById(topic.repoId)?.repoPath : undefined;
      if (!topic || (repoPath !== undefined && path.resolve(repoPath) === key)) {
        return false;
      }
      return linkStoredWorktree(topic, key, createdByTopic);
    });
    if (changed) {
      void this.dependencies.workspaceChanged();
    }
  }

  // topic の session の記録を書き換える。update が null を返したら書かない。書いたら true。
  updateTopicSessions(
    topicId: string,
    update: (sessions: readonly StoredTopicSession[]) => StoredTopicSession[] | null,
  ): boolean {
    return updateWorkspace((workspace) => {
      const topic = findStoredTopic(workspace, topicId);
      const sessions = topic ? update(topic.sessions) : null;
      if (!topic || !sessions) {
        return false;
      }
      topic.sessions = sessions;
      return true;
    });
  }

  // 起動時の掃除。agent が session を作る前に終わった session は、resume できないので消す。
  removeUnresolvedSessions(): void {
    updateWorkspace(removeUnresolvedStoredSessions);
  }

  private async loadRepoList(): Promise<RepoListItem[]> {
    return (
      this.services.worktrees.getLatestRepoList() ?? (await this.services.worktrees.listRepos())
    );
  }
}
