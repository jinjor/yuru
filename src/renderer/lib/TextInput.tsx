import type { KeyboardEvent, Ref } from "react";
import "./TextInput.css";

interface TextInputProps {
  autoFocus?: boolean;
  disabled?: boolean;
  // 読み上げ用の名前。placeholder が無いときに、何を入れる欄かを伝える。
  label?: string;
  onBlur?: () => void;
  onChange: (value: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  placeholder?: string;
  ref?: Ref<HTMLInputElement>;
  value: string;
}

// アプリ全体で使う 1 行のテキスト入力欄。
export function TextInput({
  autoFocus,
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
      className="text-input"
      autoFocus={autoFocus}
      disabled={disabled}
      aria-label={label}
      onBlur={onBlur}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      placeholder={placeholder}
      value={value}
    />
  );
}
