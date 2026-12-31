import { Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { TopicListItem, SidebarSelection } from "../../../shared/topics";
import type { RepoListItem } from "../../../shared/worktrees";
import { EmptyState } from "../../lib/EmptyState";
import { IconButton } from "../../lib/IconButton";
import { ReorderGroup, ReorderHandle, ReorderIgnore, ReorderItem } from "../../lib/Reorder";
import { invoke } from "../../lib/ipc";
import { CloseTopicModal } from "./CloseTopicModal";
import { MainCard, TopicCard } from "./TopicCard";
import { TopicNameModal } from "./TopicNameModal";
import { sortReposByIds, sortTopicsByIds } from "./sidebarOrder";
import styles from "./sidebar.module.css";

interface RepoListProps {
  repos: RepoListItem[];
  topics: TopicListItem[];
  selection: SidebarSelection | null;
  onSelectMain: (repoId: string) => void;
  onSelectTopic: (topicId: string) => void;
  onTopicClosing: (topic: TopicListItem) => void;
}

interface PendingList<T> {
  token: object;
  items: T[];
}

function showUntilSettled<T>(
  setPending: (update: (prev: PendingList<T> | null) => PendingList<T> | null) => void,
  liveItems: T[],
  update: (current: T[]) => T[],
): () => void {
  const token = {};
  setPending((prev) => ({ token, items: update(prev?.items ?? liveItems) }));
  return () => {
    setPending((prev) => (prev?.token === token ? null : prev));
  };
}

export function RepoList({
  repos: liveRepos,
  topics: liveTopics,
  selection,
  onSelectMain,
  onSelectTopic,
  onTopicClosing,
}: RepoListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const [pendingRepos, setPendingRepos] = useState<PendingList<RepoListItem> | null>(null);
  const [pendingTopics, setPendingTopics] = useState<PendingList<TopicListItem> | null>(null);
  const repos = pendingRepos?.items ?? liveRepos;
  const topics = pendingTopics?.items ?? liveTopics;
  const [openMenuTopicId, setOpenMenuTopicId] = useState<string | null>(null);
  const [creatingRepoId, setCreatingRepoId] = useState<string | null>(null);
  const [renamingTopicId, setRenamingTopicId] = useState<string | null>(null);
  const [closeTargetTopicId, setCloseTargetTopicId] = useState<string | null>(null);
  const [closingTopicIds, setClosingTopicIds] = useState<ReadonlySet<string>>(() => new Set());
  const renamingTopic = topics.find((topic) => topic.topicId === renamingTopicId);
  const closeTargetTopic = topics.find((topic) => topic.topicId === closeTargetTopicId);

  const handleReorderRepos = useCallback(
    (repoIds: string[]): void => {
      const settle = showUntilSettled(setPendingRepos, liveRepos, (current) =>
        sortReposByIds(current, repoIds),
      );
      void invoke("repos:reorder", repoIds).then(settle);
    },
    [liveRepos],
  );

  const handleReorderTopics = useCallback(
    (repoId: string, topicIds: string[]): void => {
      const settle = showUntilSettled(setPendingTopics, liveTopics, (current) =>
        sortTopicsByIds(current, repoId, topicIds),
      );
      void invoke("topics:reorder", repoId, topicIds).then(settle);
    },
    [liveTopics],
  );

  const closeTopic = (topic: TopicListItem): void => {
    setCloseTargetTopicId(null);
    onTopicClosing(topic);
    setClosingTopicIds((prev) => new Set(prev).add(topic.topicId));
    void invoke("topics:close", topic.topicId).finally(() => {
      setClosingTopicIds((prev) => {
        const next = new Set(prev);
        next.delete(topic.topicId);
        return next;
      });
    });
  };

  useEffect(() => {
    if (!openMenuTopicId) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (listRef.current?.contains(event.target as Node)) {
        return;
      }
      setOpenMenuTopicId(null);
    };
    window.addEventListener("pointerdown", handlePointerDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [openMenuTopicId]);

  if (repos.length === 0) {
    return <EmptyState>No repositories</EmptyState>;
  }

  return (
    <>
      <ReorderGroup itemIds={repos.map((repo) => repo.id)} onReorder={handleReorderRepos}>
        <div
          ref={listRef}
          className={styles.repoList}
          role="list"
          aria-label="Repos"
          onClick={() => setOpenMenuTopicId(null)}
        >
          {repos.map((repo) => (
            <ReorderItem key={repo.id} id={repo.id} draggingClassName={styles.repoGroupDragging}>
              <div className={styles.repoGroup} role="listitem" aria-label={repo.repoPath}>
                <ReorderHandle>
                  <div className={styles.repoRow} title={repo.repoPath}>
                    <div className={styles.repoRowText}>
                      <span className={styles.repoName} role="heading" aria-level={3}>
                        {repo.repoPath.split("/").pop() || repo.repoPath}
                      </span>
                      <span className={styles.repoPath}>{repo.repoPath}</span>
                    </div>
                    <ReorderIgnore>
                      <IconButton
                        className={styles.repoRowNewBtn}
                        label="New topic"
                        onClick={() => setCreatingRepoId(repo.id)}
                      >
                        <Plus size={15} strokeWidth={2} aria-hidden="true" />
                      </IconButton>
                    </ReorderIgnore>
                  </div>
                </ReorderHandle>
                <RepoCards
                  repo={repo}
                  topics={topics.filter((topic) => topic.repoId === repo.id)}
                  selection={selection}
                  closingTopicIds={closingTopicIds}
                  openMenuTopicId={openMenuTopicId}
                  onToggleMenu={(topicId) => {
                    setOpenMenuTopicId((prev) => (prev === topicId ? null : topicId));
                  }}
                  onSelectMain={(repoId) => {
                    setOpenMenuTopicId(null);
                    onSelectMain(repoId);
                  }}
                  onSelectTopic={(topicId) => {
                    setOpenMenuTopicId(null);
                    onSelectTopic(topicId);
                  }}
                  onRenameTopic={(topicId) => {
                    setOpenMenuTopicId(null);
                    setRenamingTopicId(topicId);
                  }}
                  onCloseTopic={(topicId) => {
                    setOpenMenuTopicId(null);
                    setCloseTargetTopicId(topicId);
                  }}
                  onReorderTopics={handleReorderTopics}
                />
              </div>
            </ReorderItem>
          ))}
        </div>
      </ReorderGroup>
      {creatingRepoId && (
        <TopicNameModal
          title="Create Topic"
          initialName=""
          submitLabel="Create"
          onClose={() => setCreatingRepoId(null)}
          onSubmit={async (name) => {
            const result = await invoke("topics:create", creatingRepoId, name);
            if (result.ok) {
              setCreatingRepoId(null);
              onSelectTopic(result.data.topicId);
            }
            return result;
          }}
        />
      )}
      {renamingTopic && (
        <TopicNameModal
          title="Rename Topic"
          initialName={renamingTopic.name}
          submitLabel="Save"
          onClose={() => setRenamingTopicId(null)}
          onSubmit={async (name) => {
            const result = await invoke("topics:rename", renamingTopic.topicId, name);
            if (result.ok) {
              setRenamingTopicId(null);
            }
            return result;
          }}
        />
      )}
      {closeTargetTopic && (
        <CloseTopicModal
          topic={closeTargetTopic}
          onCancel={() => setCloseTargetTopicId(null)}
          onConfirm={() => closeTopic(closeTargetTopic)}
        />
      )}
    </>
  );
}

interface RepoCardsProps {
  repo: RepoListItem;
  topics: TopicListItem[];
  selection: SidebarSelection | null;
  closingTopicIds: ReadonlySet<string>;
  openMenuTopicId: string | null;
  onToggleMenu: (topicId: string) => void;
  onSelectMain: (repoId: string) => void;
  onSelectTopic: (topicId: string) => void;
  onRenameTopic: (topicId: string) => void;
  onCloseTopic: (topicId: string) => void;
  onReorderTopics: (repoId: string, topicIds: string[]) => void;
}

function RepoCards({
  repo,
  topics,
  selection,
  closingTopicIds,
  openMenuTopicId,
  onToggleMenu,
  onSelectMain,
  onSelectTopic,
  onRenameTopic,
  onCloseTopic,
  onReorderTopics,
}: RepoCardsProps) {
  return (
    <ReorderGroup
      itemIds={topics.map((topic) => topic.topicId)}
      onReorder={(topicIds) => onReorderTopics(repo.id, topicIds)}
    >
      <div className={styles.repoCards} role="listbox" aria-label="Topics">
        <MainCard
          worktree={repo.mainWorktree}
          selected={selection?.kind === "main" && selection.repoId === repo.id}
          onSelect={() => onSelectMain(repo.id)}
        />
        {topics.map((topic) => (
          <ReorderItem
            key={topic.topicId}
            id={topic.topicId}
            draggingClassName={styles.cardDragging}
          >
            <TopicCard
              topic={topic}
              selected={selection?.kind === "topic" && selection.topicId === topic.topicId}
              closing={closingTopicIds.has(topic.topicId)}
              menuOpen={openMenuTopicId === topic.topicId}
              onSelect={() => onSelectTopic(topic.topicId)}
              onToggleMenu={() => onToggleMenu(topic.topicId)}
              onRename={() => onRenameTopic(topic.topicId)}
              onClose={() => onCloseTopic(topic.topicId)}
            />
          </ReorderItem>
        ))}
      </div>
    </ReorderGroup>
  );
}
