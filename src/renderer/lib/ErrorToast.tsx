import { CircleAlert, X } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { IconButton } from "./IconButton";
import "./ErrorToast.css";

const AUTO_DISMISS_MS = 5000;

export type ShowErrorToast = (message: string, detail?: string) => void;

interface ToastEntry {
  id: number;
  message: string;
  detail?: string;
}

const ErrorToastContext = createContext<ShowErrorToast | null>(null);

export function useErrorToast(): ShowErrorToast {
  const showErrorToast = useContext(ErrorToastContext);
  if (!showErrorToast) {
    throw new Error("useErrorToast must be used inside ErrorToastProvider");
  }
  return showErrorToast;
}

// 画面右下に出す一時エラー通知の受け口。通知は連続しても潰さず縦に積み、個別に 5 秒で消える。
// children は外から受け取るので、通知が増減してもアプリ本体は再描画されない。
export function ErrorToastProvider({ children }: { children: ReactNode }) {
  const nextIdRef = useRef(0);
  const [toasts, setToasts] = useState<ToastEntry[]>([]);

  const showErrorToast = useCallback<ShowErrorToast>((message, detail) => {
    const id = ++nextIdRef.current;
    setToasts((prev) => [...prev, { id, message, detail }]);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  return (
    <ErrorToastContext value={showErrorToast}>
      {children}
      {toasts.length > 0 && (
        <div className="error-toast-stack">
          {toasts.map((toast) => (
            <ErrorToastItem key={toast.id} toast={toast} onDismiss={dismissToast} />
          ))}
        </div>
      )}
    </ErrorToastContext>
  );
}

function ErrorToastItem({
  toast,
  onDismiss,
}: {
  toast: ToastEntry;
  onDismiss: (id: number) => void;
}) {
  const { id } = toast;
  useEffect(() => {
    const timeoutId = window.setTimeout(() => onDismiss(id), AUTO_DISMISS_MS);
    return () => window.clearTimeout(timeoutId);
  }, [id, onDismiss]);

  return (
    <div className="error-toast" role="alert">
      <CircleAlert className="error-toast-icon" size={16} strokeWidth={2} aria-hidden="true" />
      <span className="error-toast-body">
        <span className="error-toast-message">{toast.message}</span>
        {toast.detail && <span className="error-toast-detail">{toast.detail}</span>}
      </span>
      <IconButton label="Dismiss notification" onClick={() => onDismiss(id)} size="sm">
        <X size={14} strokeWidth={2} aria-hidden="true" />
      </IconButton>
    </div>
  );
}
