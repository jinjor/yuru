// yuru CLI から topic を指定せずに始めた session の topic 名。最初のプロンプトの 1 行目を短く
// したもの。プロンプトが無いか空なら null。
const TOPIC_NAME_MAX_LENGTH = 40;

export function deriveTopicNameFromPrompt(prompt: string | undefined): string | null {
  const firstLine = prompt
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) {
    return null;
  }
  const characters = [...firstLine];
  return characters.length <= TOPIC_NAME_MAX_LENGTH
    ? firstLine
    : `${characters.slice(0, TOPIC_NAME_MAX_LENGTH - 1).join("")}…`;
}
