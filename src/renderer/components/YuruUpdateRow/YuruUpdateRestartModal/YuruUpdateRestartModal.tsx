import { AlertTriangle } from "lucide-react";
import { Button } from "../../../lib/Button";
import { Modal } from "../../../lib/Modal";
import styles from "./YuruUpdateRestartModal.module.css";

interface YuruUpdateRestartModalProps {
  onCancel: () => void;
  onRestart: () => void;
}

export function YuruUpdateRestartModal({ onCancel, onRestart }: YuruUpdateRestartModalProps) {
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
