import { useMemo } from "react";
import { encode } from "uqr";
import { Button } from "../../../lib/Button";
import { Modal } from "../../../lib/Modal";
import styles from "./mobile-terminals.module.css";

const QUIET_ZONE_MODULES = 4;

interface PairingModalProps {
  url: string;
  onClose: () => void;
}

export function PairingModal({ url, onClose }: PairingModalProps) {
  return (
    <Modal label="Open on mobile" onClose={onClose} topOffset={120}>
      <div className={styles.pairingDialog}>
        <div className={styles.pairingDialogHeader}>Open on mobile</div>
        <div className={styles.pairingDialogBody}>
          <QrCode text={url} />
          <p className={styles.pairingDialogText}>
            Scan with a mobile device on the same Wi-Fi network. Your browser will warn that the
            connection is not private. Continue to open the terminal.
          </p>
        </div>
        <div className={styles.pairingDialogActions}>
          <Button onClick={onClose}>Cancel</Button>
        </div>
      </div>
    </Modal>
  );
}

function QrCode({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const code = encode(text, { ecc: "M", border: QUIET_ZONE_MODULES });
    return {
      size: code.size,
      path: code.data
        .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : "")))
        .join(""),
    };
  }, [text]);
  return (
    <svg
      className={styles.qrCode}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label="QR code"
    >
      <path d={path} />
    </svg>
  );
}
