import "./base.css";
import "./renderCountHook";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { ErrorToastProvider } from "./lib/ErrorToast";
import { send } from "./lib/ipc";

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
