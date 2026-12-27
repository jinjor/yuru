import type { KeyboardEvent, Ref } from "react";
import styles from "./TextInput.module.css";

interface TextInputProps {
  autoFocus?: boolean;
  className?: string;
  disabled?: boolean;
  label?: string;
  onBlur?: () => void;
  onChange: (value: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  placeholder?: string;
  ref?: Ref<HTMLInputElement>;
  value: string;
}

export function TextInput({
  autoFocus,
  className,
  disabled,
  label,
  onBlur,
  onChange,
  onKeyDown,
  placeholder,
  ref,
  value,
}: TextInputProps) {
  return (
    <input
      ref={ref}
      type="text"
      className={[styles.textInput, className ?? ""].filter((name) => name !== "").join(" ")}
      autoFocus={autoFocus}
      disabled={disabled}
      aria-label={label}
      onBlur={onBlur}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) {
          return;
        }
        onKeyDown?.(event);
      }}
      placeholder={placeholder}
      value={value}
    />
  );
}
