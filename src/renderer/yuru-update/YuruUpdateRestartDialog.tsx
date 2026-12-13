import { AlertTriangle } from "lucide-react";
import { Button } from "../lib/Button";
import { Modal } from "../lib/Modal";
import styles from "./yuru-update.module.css";

interface YuruUpdateRestartDialogProps {
  onCancel: () => void;
  onRestart: () => void;
}

// 作業中の session を巻き込む時だけ出す確認。何が動いているかは左ペインに見えているので、
// ここには書かない。
export function YuruUpdateRestartDialog({ onCancel, onRestart }: YuruUpdateRestartDialogProps) {
  return (
    <Modal label="Restart to update" onClose={onCancel} topOffset={160}>
      <div className={styles.yuruUpdateDialog}>
        <div className={styles.yuruUpdateDialogHead}>
          <AlertTriangle size={15} strokeWidth={2} aria-hidden="true" />
          <span>Restart to update</span>
        </div>
        <div className={styles.yuruUpdateDialogBody}>
          <p>A session is still working. Restarting stops it.</p>
        </div>
        <div className={styles.yuruUpdateDialogFoot}>
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant="primary" onClick={onRestart}>
            Restart
          </Button>
        </div>
      </div>
    </Modal>
  );
}
