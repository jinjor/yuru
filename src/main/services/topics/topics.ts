import { randomUUID } from "crypto";
import path from "path";
import type {
  TopicCloseTarget,
  TopicNameError,
  TopicPullRequestCounts,
  TopicWorktree,
  SidebarSelection,
  TopicsState,
} from "../../../shared/topics.js";
import type { RepoListItem } from "../../../shared/worktrees.js";
import type { ResolvedWorktreePathLink } from "../../../shared/worktree-files.js";
import type { Result } from "../../../shared/result.js";
import { resolveExistingRealPath, statExisting } from "../../infra/fs.js";
import { isWorktreeDirty } from "../../infra/git/worktree.js";
import { fail, ok } from "../../result.js";
import type { Errors } from "../errors/index.js";
import type { Repos } from "../repos/index.js";
import type { WorktreeFiles } from "../worktree-files/index.js";
import type { Worktrees } from "../worktrees/index.js";
import {
  loadTopicsFile,
  updateTopicsFile,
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
import { buildTopicWorktrees } from "./topic-worktrees.js";
import { UnlinkedWorktreeMonitor } from "./unlinked-worktree-monitor.js";

interface TopicsDependencies {
  onTopicsChanged(): Promise<void>;
}

interface TopicCloseListener {
  stopProcesses?: (topicId: string) => Promise<void>;
  onClosed?: (topicId: string) => void;
}

interface TopicsServices {
  repos: Repos;
  worktrees: Worktrees;
  worktreeFiles: WorktreeFiles;
  errors: Errors;
}

export class Topics {
  private readonly dependencies: TopicsDependencies;
  private readonly services: TopicsServices;
  private readonly closeListeners: TopicCloseListener[] = [];
  private readonly unlinkedWorktreeMonitor: UnlinkedWorktreeMonitor;

  constructor(dependencies: TopicsDependencies, services: TopicsServices) {
    this.dependencies = dependencies;
    this.services = services;
    this.unlinkedWorktreeMonitor = new UnlinkedWorktreeMonitor({
      loadTopics: () => loadTopicsFile().topics,
      recordUnlinked: (worktree) => {
        services.errors.recordAppWarning({
          code: "unknown",
          message: `Worktree "${worktree.name}" is not linked to any topic.`,
          detail: worktree.worktreePath,
        });
      },
    });
    services.worktrees.addRepoListListener((repoList) => {
      this.unlinkedWorktreeMonitor.observeRepoList(repoList);
      void this.dependencies.onTopicsChanged();
    });
    services.worktrees.addRemovalListener({
      onRemoved: (_worktreeId, worktreePath) => {
        if (
          updateTopicsFile((stored) => unlinkStoredWorktree(stored, path.resolve(worktreePath)))
        ) {
          void this.dependencies.onTopicsChanged();
        }
      },
    });
  }

  addTopicCloseListener(listener: TopicCloseListener): void {
    this.closeListeners.push(listener);
  }

  getState(): TopicsState {
    const repoIds = new Set(this.services.repos.listRepos().map((repo) => repo.id));
    const stored = loadTopicsFile();
    return {
      topics: stored.topics
        .filter((topic) => repoIds.has(topic.repoId))
        .map((topic) => ({
          topicId: topic.id,
          repoId: topic.repoId,
          name: topic.name,
          selectedWorktreeId: topic.selectedWorktreeId,
        })),
      selection: stored.selection,
    };
  }

  findTopic(topicId: string): StoredTopic | null {
    return findStoredTopic(loadTopicsFile(), topicId);
  }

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
    updateTopicsFile((stored) => {
      stored.topics.push({
        id: topicId,
        repoId,
        name: trimmed,
        sessions: [],
        worktrees: [],
        selectedWorktreeId: null,
      });
      return true;
    });
    await this.dependencies.onTopicsChanged();
    return ok({ topicId });
  }

  async renameTopic(topicId: string, name: string): Promise<Result<void, TopicNameError>> {
    const trimmed = name.trim();
    if (!trimmed) {
      return fail({ kind: "empty-name" });
    }
    const found = updateTopicsFile((stored) => {
      const topic = findStoredTopic(stored, topicId);
      if (topic) {
        topic.name = trimmed;
      }
      return topic !== null;
    });
    if (!found) {
      return fail({ kind: "topic-not-found" });
    }
    await this.dependencies.onTopicsChanged();
    return ok(undefined);
  }

  async reorderTopics(repoId: string, topicIds: string[]): Promise<void> {
    updateTopicsFile((stored) => reorderStoredTopics(stored, repoId, topicIds));
    await this.dependencies.onTopicsChanged();
  }

  saveSelection(selection: SidebarSelection): void {
    updateTopicsFile((stored) => {
      stored.selection = selection;
      return true;
    });
  }

  saveSelectedWorktree(topicId: string, worktreeId: string): void {
    updateTopicsFile((stored) => {
      const topic = findStoredTopic(stored, topicId);
      if (topic) {
        topic.selectedWorktreeId = worktreeId;
      }
      return topic !== null;
    });
  }

  async listTopicWorktrees(topicId: string): Promise<TopicWorktree[]> {
    const topic = this.findTopic(topicId);
    return topic ? buildTopicWorktrees(topic, await this.loadRepoList()) : [];
  }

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

  async resolvePathLink(topicId: string, rawPath: string): Promise<ResolvedWorktreePathLink[]> {
    const worktrees = await this.listTopicWorktrees(topicId);
    return this.services.worktreeFiles.resolvePathLinkAcrossWorktrees(
      worktrees.map((worktree) => worktree.worktreeId),
      rawPath,
    );
  }

  async listTopicCloseTargets(topicId: string): Promise<TopicCloseTarget[]> {
    const sharedPaths = new Set(
      loadTopicsFile()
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

  async closeTopic(topicId: string): Promise<void> {
    const targets = await this.listTopicCloseTargets(topicId);
    await Promise.all(this.closeListeners.map((listener) => listener.stopProcesses?.(topicId)));
    for (const target of targets) {
      try {
        await this.services.worktrees.executeRemoval(target.worktreeId, true);
      } catch (error) {
        this.services.errors.recordAppError(this.services.errors.formatAppError(error));
      }
    }
    updateTopicsFile((stored) => removeStoredTopic(stored, topicId));
    for (const listener of this.closeListeners) {
      listener.onClosed?.(topicId);
    }
    await this.dependencies.onTopicsChanged();
  }

  async linkCreatedWorktree(topicId: string, reportedPath: string): Promise<string | null> {
    const realPath = await resolveExistingRealPath(reportedPath);
    if (realPath === null) {
      return null;
    }
    const repoList = await this.services.worktrees.listRepos();
    for (const worktree of repoList.flatMap((repo) => repo.taskWorktrees)) {
      if ((await resolveExistingRealPath(worktree.worktreePath)) === realPath) {
        this.linkWorktree(topicId, worktree.worktreePath, true);
        return worktree.worktreePath;
      }
    }
    return null;
  }

  async unlinkMissingWorktree(worktreePath: string): Promise<void> {
    if ((await statExisting(worktreePath)) !== null) {
      return;
    }
    if (updateTopicsFile((stored) => unlinkStoredWorktree(stored, path.resolve(worktreePath)))) {
      await this.dependencies.onTopicsChanged();
    }
  }

  linkWorktree(topicId: string, worktreePath: string, createdByTopic: boolean): void {
    const key = path.resolve(worktreePath);
    const changed = updateTopicsFile((stored) => {
      const topic = findStoredTopic(stored, topicId);
      const repoPath = topic ? this.services.repos.findById(topic.repoId)?.repoPath : undefined;
      if (!topic || (repoPath !== undefined && path.resolve(repoPath) === key)) {
        return false;
      }
      return linkStoredWorktree(topic, key, createdByTopic);
    });
    if (changed) {
      void this.dependencies.onTopicsChanged();
    }
  }

  updateTopicSessions(
    topicId: string,
    update: (sessions: readonly StoredTopicSession[]) => StoredTopicSession[] | null,
  ): boolean {
    return updateTopicsFile((stored) => {
      const topic = findStoredTopic(stored, topicId);
      const sessions = topic ? update(topic.sessions) : null;
      if (!topic || !sessions) {
        return false;
      }
      topic.sessions = sessions;
      return true;
    });
  }

  removeUnresolvedSessions(): void {
    updateTopicsFile(removeUnresolvedStoredSessions);
  }

  private async loadRepoList(): Promise<RepoListItem[]> {
    return (
      this.services.worktrees.getLatestRepoList() ?? (await this.services.worktrees.listRepos())
    );
  }
}
