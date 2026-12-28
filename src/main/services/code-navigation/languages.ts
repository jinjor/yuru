import path from "path";
import {
  CODE_NAVIGATION_EXTENSIONS,
  type CodeNavigationOrigin,
} from "../../../shared/code-navigation.js";
import type { Language } from "./language.js";
import { typescriptLanguage } from "./typescript/index.js";

const languageByExtension: Record<(typeof CODE_NAVIGATION_EXTENSIONS)[number], Language> = {
  ts: typescriptLanguage,
  tsx: typescriptLanguage,
  mts: typescriptLanguage,
  cts: typescriptLanguage,
};

// 対象外のファイルなら null。
export function findLanguage(filePath: CodeNavigationOrigin["path"]): Language | null {
  const extension = path.extname(filePath).slice(1).toLowerCase();
  const supported = CODE_NAVIGATION_EXTENSIONS.find((candidate) => candidate === extension);
  return supported ? languageByExtension[supported] : null;
}
