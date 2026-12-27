import type { TopicListItem } from "../../shared/topics";
import type { RepoListItem } from "../../shared/worktrees";

export function sortReposByIds(repos: RepoListItem[], repoIds: string[]): RepoListItem[] {
  const orderByRepoId = new Map(repoIds.map((repoId, index) => [repoId, index]));
  return [...repos].sort(
    (a, b) => (orderByRepoId.get(a.id) ?? repos.length) - (orderByRepoId.get(b.id) ?? repos.length),
  );
}

// 並び替え直後の一覧。repo をまたがないので、対象 repo の topic だけを並べ替える。
export function sortTopicsByIds(
  topics: TopicListItem[],
  repoId: string,
  topicIds: string[],
): TopicListItem[] {
  const orderByTopicId = new Map(topicIds.map((topicId, index) => [topicId, index]));
  const getSortOrder = (topic: TopicListItem): number =>
    orderByTopicId.get(topic.topicId) ?? topicIds.length;
  const repoTopics = topics.filter((topic) => topic.repoId === repoId);
  const sorted = [...repoTopics].sort((a, b) => getSortOrder(a) - getSortOrder(b));
  return [...topics.filter((topic) => topic.repoId !== repoId), ...sorted];
}
