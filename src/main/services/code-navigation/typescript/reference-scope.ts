import path from "path";
import { readRegularFile, statRegularFile } from "../../../infra/fs.js";
import type { OpenDocument } from "../../../infra/language-server/language-server.js";
import { isPathWithin } from "../../../infra/path.js";
import type { ReferenceScope, ReferenceScopeQuery } from "../language.js";
import { findFilesContainingNames } from "./candidate-files.js";
import { getTypescriptLanguageId } from "./language-id.js";

const CONFIG_FILE_NAME = "tsconfig.json";

// 一度に開く候補プロジェクトの代表ファイルの上限。
const MAX_OPEN_PROJECTS = 30;

const IDENTIFIER = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;

// サーバーは、まだ一度も開かれていない独立した tsconfig.json は自動で読み込まない。
// 名前が書かれているファイルが見つかったプロジェクトごとに代表ファイルを 1 つ開いておく。
export async function selectReferenceScope({
  worktreePath,
  originPath,
  definitionPath,
  symbolNames,
}: ReferenceScopeQuery): Promise<ReferenceScope> {
  const names = symbolNames.filter((name) => IDENTIFIER.test(name));
  const candidates = await findFilesContainingNames(worktreePath, names);
  const { files, omittedProject } = await pickRepresentativeFiles(worktreePath, candidates);
  const requiredFiles = new Set([
    originPath,
    ...(definitionPath === null ? [] : [definitionPath]),
    ...files,
  ]);
  const documents = (await Promise.all(Array.from(requiredFiles, readDocument))).filter(
    (document) => document !== null,
  );
  return { documents, truncated: omittedProject };
}

// 同じ tsconfig.json に属するファイルは 1 つ開けばプロジェクト全体が読み込まれるため、
// tsconfig.json ごとに先頭の 1 ファイルだけを代表として選ぶ。tsconfig.json の無いファイルは
// それぞれ個別に扱う。
async function pickRepresentativeFiles(
  worktreePath: string,
  filePaths: readonly string[],
): Promise<{ files: string[]; omittedProject: boolean }> {
  const hasConfigCache = new Map<string, Promise<boolean>>();
  const representativeByProject = new Map<string, string>();
  for (const filePath of filePaths) {
    const project = (await findNearestTsconfig(worktreePath, filePath, hasConfigCache)) ?? filePath;
    if (!representativeByProject.has(project)) {
      representativeByProject.set(project, filePath);
    }
  }
  const representatives = Array.from(representativeByProject.values());
  return {
    files: representatives.slice(0, MAX_OPEN_PROJECTS),
    omittedProject: representatives.length > MAX_OPEN_PROJECTS,
  };
}

async function findNearestTsconfig(
  worktreePath: string,
  filePath: string,
  hasConfigCache: Map<string, Promise<boolean>>,
): Promise<string | null> {
  let directory = path.dirname(filePath);
  while (isPathWithin(worktreePath, directory)) {
    const configPath = path.join(directory, CONFIG_FILE_NAME);
    let exists = hasConfigCache.get(directory);
    if (!exists) {
      exists = statRegularFile(configPath).then((stats) => stats !== null);
      hasConfigCache.set(directory, exists);
    }
    if (await exists) {
      return configPath;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      break;
    }
    directory = parent;
  }
  return null;
}

async function readDocument(filePath: string): Promise<OpenDocument | null> {
  const buffer = await readRegularFile(filePath);
  return (
    buffer && {
      path: filePath,
      languageId: getTypescriptLanguageId(filePath),
      text: buffer.toString("utf-8"),
    }
  );
}
