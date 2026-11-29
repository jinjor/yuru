// The TUI treats input arriving in one chunk as a paste and swallows an Enter
// included in it (observed suppression window ~120ms), so the message and the
// Enter must be separate writes with a gap.
const ENTER_DELAY_MS = 500;
const VERIFY_POLL_INTERVAL_MS = 500;
const VERIFY_TIMEOUT_MS = 10_000;
const BRACKETED_PASTE_START = "\u001b[200~";
const BRACKETED_PASTE_END = "\u001b[201~";

interface TerminalInputWriter {
  write(data: string): void;
}

export interface SubmitTerminalInputOptions {
  // Confirms the input was received. Resolves true without verification when omitted.
  verify?: () => Promise<boolean>;
}

// テストの偽の時計 (vi.useFakeTimers) で進められるよう、グローバルの setTimeout で待つ。
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

// タブと改行以外の端末制御文字を含むか。制御文字は文字として届かず、端末の操作として
// 解釈される (ESC なら貼り付けの終わりの合図も偽装できる)。
export function hasTerminalControlCharacter(input: string): boolean {
  return Array.from(input).some((character) => {
    const codePoint = character.codePointAt(0)!;
    return (
      codePoint <= 0x08 ||
      (codePoint >= 0x0b && codePoint <= 0x1f) ||
      (codePoint >= 0x7f && codePoint <= 0x9f)
    );
  });
}

export async function submitTerminalInput(
  writer: TerminalInputWriter,
  input: string,
  options: SubmitTerminalInputOptions = {},
): Promise<boolean> {
  if (hasTerminalControlCharacter(input)) {
    throw new Error(
      "Text written to a terminal may contain tabs and line feeds, but no other terminal control characters.",
    );
  }
  writer.write(`${BRACKETED_PASTE_START}${input}${BRACKETED_PASTE_END}`);
  await sleep(ENTER_DELAY_MS);
  writer.write("\r");

  if (!options.verify) {
    return true;
  }
  const deadline = Date.now() + VERIFY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await options.verify()) {
      return true;
    }
    await sleep(VERIFY_POLL_INTERVAL_MS);
  }
  return false;
}
