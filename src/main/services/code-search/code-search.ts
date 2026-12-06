import type { Result } from "../../../shared/result.js";
import type { CodeSearchResult } from "../../../shared/code-search.js";
import type { Worktrees } from "../worktrees/index.js";
import {
  CODE_SEARCH_RESULT_LIMIT,
  createEmptyCodeSearchResult,
  isCodeSearchCancelledError,
  searchCode,
} from "./ripgrep.js";
import { fail, ok } from "../../result.js";
import type { Errors } from "../errors/index.js";

// worktree の中の全文検索。worktree ごとに、走っている検索は 1 つだけにする。
export class CodeSearch {
  private readonly errors: Errors;
  private readonly worktrees: Worktrees;
  private readonly activeSearches = new Map<string, AbortController>();

  constructor(services: { errors: Errors; worktrees: Worktrees }) {
    this.errors = services.errors;
    this.worktrees = services.worktrees;
    this.worktrees.addRemovalListener({
      onRemoved: (worktreeId) => {
        this.cancel(worktreeId);
      },
    });
  }

  async search(
    worktreeId: string,
    query: string,
  ): Promise<Result<CodeSearchResult, { message: string; detail?: string }>> {
    this.cancel(worktreeId);

    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return fail({
        code: "invalid_path",
        message: "Selected worktree is no longer available.",
      });
    }

    const controller = new AbortController();
    this.activeSearches.set(worktreeId, controller);
    try {
      return ok(
        await searchCode(worktreePath, query, {
          signal: controller.signal,
          limit: CODE_SEARCH_RESULT_LIMIT,
        }),
      );
    } catch (error) {
      if (isCodeSearchCancelledError(error)) {
        return ok(createEmptyCodeSearchResult(query, CODE_SEARCH_RESULT_LIMIT));
      }
      return fail(this.errors.toAppError(error, { command: "rg" }));
    } finally {
      if (this.activeSearches.get(worktreeId) === controller) {
        this.activeSearches.delete(worktreeId);
      }
    }
  }

  cancel(worktreeId: string): void {
    const activeSearch = this.activeSearches.get(worktreeId);
    if (!activeSearch) {
      return;
    }
    activeSearch.abort();
    this.activeSearches.delete(worktreeId);
  }
}
