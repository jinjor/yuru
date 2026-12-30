import type { YuruUpdateState } from "../../../shared/yuru-update.js";
import { canUpdateYuru, type RunningAppContext } from "./can-update.js";
import { createYuruUpdateRunner, type YuruUpdateRunner } from "./runner.js";
import type { Errors } from "../errors/index.js";

interface YuruUpdateDeps {
  runningApp: RunningAppContext;
  cliPath: string;
  onStateChanged(state: YuruUpdateState): void;
  quit(): void;
}

export class YuruUpdate {
  private readonly deps: YuruUpdateDeps;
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

  async startUpdate(): Promise<void> {
    if (this.state.phase !== "idle" && this.state.phase !== "ready") {
      return;
    }

    this.setState({ phase: "updating" });
    const result = await this.runner.downloadApp();
    if (!result.ok) {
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
    this.deps.onStateChanged(state);
  }
}
