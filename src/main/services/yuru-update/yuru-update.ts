import type { YuruUpdateState } from "../../../shared/yuru-update.js";
import { canUpdateYuru, type RunningAppContext } from "./can-update.js";
import { createYuruUpdateRunner, type YuruUpdateRunner } from "./runner.js";
import type { Errors } from "../errors/index.js";

interface YuruUpdateDeps {
  // いま動いている Yuru。差し替え対象の Yuru.app 自身のときだけ更新できる。
  runningApp: RunningAppContext;
  // 更新を実行する CLI (いま動いている Yuru に同梱されたもの)。
  cliPath: string;
  stateChanged(state: YuruUpdateState): void;
  quit(): void;
}

// 画面から `yuru latest` 相当を実行する。更新は Yuru の終了を挟んで前半と後半に分かれ、
// 前半が終わった `ready` の状態で止まる。いつ再起動するかはユーザーが決める。
export class YuruUpdate {
  private readonly deps: YuruUpdateDeps;
  // 更新は画面に出力を出さないので、失敗はここから error center へ渡す。
  private readonly errors: Errors;
  private readonly runner: YuruUpdateRunner;
  private state: YuruUpdateState;
  private restarting = false;

  constructor(deps: YuruUpdateDeps, services: { errors: Errors }) {
    this.deps = deps;
    this.errors = services.errors;
    this.runner = createYuruUpdateRunner(deps.cliPath);
    const canUpdate = canUpdateYuru(deps.runningApp);
    this.state = canUpdate.ok
      ? { phase: "idle" }
      : { phase: "unavailable", reason: canUpdate.reason };
  }

  getState(): YuruUpdateState {
    return this.state;
  }

  // `ready` からも呼べる。放置している間に main が進んだ時に取り直すためで、
  // 新しい版の有無にかかわらずダウンロードし直す。
  async startUpdate(): Promise<void> {
    if (this.state.phase !== "idle" && this.state.phase !== "ready") {
      return;
    }

    this.setState({ phase: "updating" });
    const result = await this.runner.downloadApp();
    if (!result.ok) {
      // 前にダウンロードした app は残っていないことがあるので、ready には戻さない。
      this.setState({ phase: "idle" });
      this.errors.recordAppError({
        code: "command_failed",
        message: "Updating Yuru failed.",
        detail: result.error.detail,
      });
      return;
    }
    this.setState({ phase: "ready" });
  }

  async restartToApplyUpdate(): Promise<void> {
    if (this.state.phase !== "ready" || this.restarting) {
      return;
    }

    this.restarting = true;
    const result = await this.runner.startAppReplacement();
    if (!result.ok) {
      // ダウンロードした app はそのままなので、ready に留めて押し直せるようにする。
      this.restarting = false;
      this.errors.recordAppError({
        code: "command_failed",
        message: "Yuru could not start the update.",
        detail: result.error.detail,
      });
      return;
    }
    this.deps.quit();
  }

  private setState(state: YuruUpdateState): void {
    this.state = state;
    this.deps.stateChanged(state);
  }
}
