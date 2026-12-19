import "./base.css";
import "./renderCountHook";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AppErrorBoundary } from "./errors/AppErrorBoundary";
import { ErrorToastProvider } from "./lib/ErrorToast";
import { send } from "./lib/ipc";

// 描画エラー (ErrorBoundary 行き) 以外の uncaught error / unhandled rejection は
// 画面を壊さないが、後から調べられるように error center に記録だけ残す。
window.addEventListener("error", (event) => {
  send("errors:reportRenderer", event.message, event.error?.stack ?? null);
});
window.addEventListener("unhandledrejection", (event) => {
  const reason: unknown = event.reason;
  if (reason instanceof Error) {
    send("errors:reportRenderer", `Unhandled rejection: ${reason.message}`, reason.stack ?? null);
    return;
  }
  send("errors:reportRenderer", `Unhandled rejection: ${String(reason)}`, null);
});

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element not found");
}
const root = createRoot(rootElement);
root.render(
  <AppErrorBoundary>
    <ErrorToastProvider>
      <App />
    </ErrorToastProvider>
  </AppErrorBoundary>,
);
