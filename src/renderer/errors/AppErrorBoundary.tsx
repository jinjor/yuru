import { AlertTriangle } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "../lib/Button";
import { send } from "../lib/ipc";
import styles from "./errors.module.css";

interface AppErrorBoundaryProps {
  children: ReactNode;
}

interface AppErrorBoundaryState {
  error: Error | null;
}

// 描画中の例外で React がツリー全体をアンマウントすると画面が真っ白になるため、
// 代わりにエラー内容と Reload 導線を出す。エラーは error center にも報告するので、
// リロード後もエラーログから確認できる。
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    const detail = [error.stack ?? error.message, errorInfo.componentStack]
      .filter(Boolean)
      .join("\n");
    send("errors:reportRenderer", "The screen failed to render.", detail);
  }

  render(): ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }
    return (
      <div className={styles.crashScreen}>
        <div className={styles.crashScreenInner}>
          <AlertTriangle
            size={26}
            strokeWidth={2}
            aria-hidden="true"
            className={styles.crashIcon}
          />
          <div className={styles.crashTitle}>Something went wrong</div>
          <p className={styles.crashText}>
            The screen failed to render. This error is saved in the error log.
          </p>
          <pre className={styles.crashError}>
            {this.state.error.stack ?? this.state.error.message}
          </pre>
          <Button variant="primary" onClick={() => location.reload()}>
            Reload
          </Button>
        </div>
      </div>
    );
  }
}
