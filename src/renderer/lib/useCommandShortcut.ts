import { useEffect } from "react";

interface CommandShortcut {
  key: string;
  shift?: boolean;
}

export function useCommandShortcut(shortcut: CommandShortcut, onTrigger: () => void): void {
  const { key, shift = false } = shortcut;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey !== shift) {
        return;
      }
      if (event.key.toLowerCase() !== key) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onTrigger();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [key, shift, onTrigger]);
}
