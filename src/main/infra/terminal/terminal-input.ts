const ENTER_DELAY_MS = 500;
const BRACKETED_PASTE_START = "\u001b[200~";
const BRACKETED_PASTE_END = "\u001b[201~";

interface TerminalInputWriter {
  write(data: string): void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function hasTerminalControlCharacter(input: string): boolean {
  return Array.from(input).some((character) => {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined) {
      return false;
    }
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
): Promise<void> {
  if (hasTerminalControlCharacter(input)) {
    throw new Error(
      "Text written to a terminal may contain tabs and line feeds, but no other terminal control characters.",
    );
  }
  writer.write(`${BRACKETED_PASTE_START}${input}${BRACKETED_PASTE_END}`);
  await sleep(ENTER_DELAY_MS);
  writer.write("\r");
}
