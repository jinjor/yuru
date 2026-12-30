import path from "path";
import type {
  CodeLocation,
  CodeNavigationOrigin,
  CodeReferences,
  CodeReferencesError,
} from "../../../shared/code-navigation.js";
import type { Result } from "../../../shared/result.js";
import { popupMenu } from "../../infra/electron/menu.js";
import { resolveExistingRealPath } from "../../infra/fs.js";
import { LanguageServerStoppedError } from "../../infra/language-server/language-server.js";
import { isPathWithin } from "../../infra/path.js";
import { fail, ok } from "../../result.js";
import type { Errors } from "../errors/index.js";
import type { Worktrees } from "../worktrees/index.js";
import { LanguageServerSlot } from "./language-server-slot.js";
import { findLanguage } from "./languages.js";
import { buildCodeReferences, formatRelativePath } from "./reference-list.js";
import { searchDefinition, searchReferences } from "./symbol-search.js";

const IDLE_TIMEOUT_MS = 5 * 60_000;

export class CodeNavigation {
  private readonly errors: Errors;
  private readonly worktrees: Worktrees;
  private readonly languageServerSlot = new LanguageServerSlot(IDLE_TIMEOUT_MS);
  private definitionSearch = new AbortController();
  private referenceSearch = new AbortController();

  constructor(services: { errors: Errors; worktrees: Worktrees }) {
    this.errors = services.errors;
    this.worktrees = services.worktrees;
  }

  async findDefinition(
    worktreeId: string,
    origin: CodeNavigationOrigin,
  ): Promise<CodeLocation | null> {
    this.definitionSearch.abort();
    this.definitionSearch = new AbortController();
    const { signal } = this.definitionSearch;
    try {
      const target = await this.prepareSearch(worktreeId, origin, signal);
      const definition = target && (await searchDefinition(target));
      return (
        definition && {
          path: formatRelativePath(target.worktreePath, definition.path),
          lineNumber: definition.range.start.line + 1,
        }
      );
    } catch (error) {
      if (!signal.aborted && !(error instanceof LanguageServerStoppedError)) {
        this.errors.recordAppWarning(this.errors.formatAppError(error));
      }
      return null;
    }
  }

  async findReferences(
    worktreeId: string,
    origin: CodeNavigationOrigin,
  ): Promise<Result<CodeReferences, CodeReferencesError>> {
    this.cancelReferenceSearch();
    this.referenceSearch = new AbortController();
    const { signal } = this.referenceSearch;
    try {
      const target = await this.prepareSearch(worktreeId, origin, signal);
      if (!target) {
        return fail({ kind: "worktree-unavailable" });
      }
      const found = await searchReferences(target);
      return ok(await buildCodeReferences(target.worktreePath, found, found.sourceTexts));
    } catch (error) {
      if (signal.aborted || error instanceof LanguageServerStoppedError) {
        return fail({ kind: "interrupted" });
      }
      const appError = this.errors.formatAppError(error);
      return fail({ kind: "analysis-failed", message: appError.message, detail: appError.detail });
    }
  }

  cancelReferenceSearch(): void {
    this.referenceSearch.abort();
  }

  async showCodeMenu(hasSymbol: boolean): Promise<boolean> {
    let isChosen = false;
    await popupMenu([
      {
        kind: "action",
        label: "Find References",
        enabled: hasSymbol,
        click: () => {
          isChosen = true;
        },
      },
    ]);
    return isChosen;
  }

  async stopForShutdown(): Promise<void> {
    await this.languageServerSlot.close();
  }

  private async prepareSearch(
    worktreeId: string,
    origin: CodeNavigationOrigin,
    signal: AbortSignal,
  ) {
    const language = findLanguage(origin.path);
    const rootPath = await this.worktrees.resolveRoot(worktreeId);
    const worktreePath = rootPath && (await resolveExistingRealPath(rootPath));
    if (!language || !worktreePath) {
      return null;
    }
    const originPath = path.resolve(worktreePath, origin.path);
    if (!isPathWithin(worktreePath, originPath)) {
      return null;
    }
    const serverRoot = await language.findServerRoot(worktreePath, originPath);
    signal.throwIfAborted();
    const languageServer = this.languageServerSlot.acquire(language, serverRoot);
    return { languageServer, language, worktreePath, origin, signal };
  }
}
