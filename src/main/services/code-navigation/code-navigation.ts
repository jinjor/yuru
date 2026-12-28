import path from "path";
import type {
  CodeLocation,
  CodeNavigationOrigin,
  CodeReferences,
  CodeReferencesError,
} from "../../../shared/code-navigation.js";
import type { Result } from "../../../shared/result.js";
import { popupMenu } from "../../infra/electron/menu.js";
import { realpathExisting } from "../../infra/fs.js";
import { LanguageServerStoppedError } from "../../infra/language-server/language-server.js";
import { isPathWithin } from "../../infra/path.js";
import { fail, ok } from "../../result.js";
import type { Errors } from "../errors/index.js";
import type { Worktrees } from "../worktrees/index.js";
import { LanguageServerSlot } from "./language-server-slot.js";
import { findLanguage } from "./languages.js";
import { toCodeReferences, toRelativePath } from "./reference-list.js";
import { searchDefinition, searchReferences } from "./symbol-search.js";

// 利用者が最後に使ってから、解析サーバーを止めるまでの時間。
const IDLE_TIMEOUT_MS = 5 * 60_000;

// コードの中の識別子から、定義と参照を探す。どちらも、走っているのは最後に頼まれた 1 つだけ。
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

  // 見つからないときも失敗したときも null を返し、画面は今のまま保つ。失敗は記録に残す。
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
          path: toRelativePath(target.worktreePath, definition.path),
          lineNumber: definition.range.start.line + 1,
        }
      );
    } catch (error) {
      if (!signal.aborted && !(error instanceof LanguageServerStoppedError)) {
        this.errors.recordAppWarning(this.errors.toAppError(error));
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
      return ok(await toCodeReferences(target.worktreePath, found, found.sourceTexts));
    } catch (error) {
      if (signal.aborted || error instanceof LanguageServerStoppedError) {
        return fail({ kind: "interrupted" });
      }
      const appError = this.errors.toAppError(error);
      return fail({ kind: "analysis-failed", message: appError.message, detail: appError.detail });
    }
  }

  cancelReferenceSearch(): void {
    this.referenceSearch.abort();
  }

  // コードの右クリックメニューを出し、参照検索が選ばれたかを返す。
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

  // アプリの終了時に呼ぶ。以後は解析サーバーを起動しない。
  async stopForShutdown(): Promise<void> {
    await this.languageServerSlot.close();
  }

  // worktree が無くなっているか、対象外のファイルなら null。
  private async prepareSearch(
    worktreeId: string,
    origin: CodeNavigationOrigin,
    signal: AbortSignal,
  ) {
    const language = findLanguage(origin.path);
    const rootPath = await this.worktrees.resolveRoot(worktreeId);
    // サーバーはシンボリックリンクをたどったパスを返すので、こちらもそろえる。
    const worktreePath = rootPath && (await realpathExisting(rootPath));
    if (!language || !worktreePath) {
      return null;
    }
    const originPath = path.resolve(worktreePath, origin.path);
    if (!isPathWithin(worktreePath, originPath)) {
      return null;
    }
    const serverRoot = await language.findServerRoot(worktreePath, originPath);
    // 待っている間に次の問い合わせが来ていたら、その worktree のサーバーを入れ替えてしまわない。
    signal.throwIfAborted();
    const languageServer = this.languageServerSlot.acquire(language, serverRoot);
    return { languageServer, language, worktreePath, origin, signal };
  }
}
