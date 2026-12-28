import path from "path";
import { readRegularFile } from "../../../infra/fs.js";
import type { OpenDocument } from "../../../infra/language-server/language-server.js";
import type { ReferenceScope, ReferenceScopeQuery, SymbolMention } from "../language.js";
import { findFilesContainingNames, findFilesImportingModules } from "./candidate-files.js";
import { getTypescriptLanguageId } from "./language-id.js";
import { TsconfigFiles } from "./tsconfig-files.js";
import { loadWorkspacePackages, type WorkspacePackages } from "./workspace-packages.js";

// 開いておくファイルの上限。サーバーは開いたファイルのプロジェクトを丸ごと読み込むので、
// 一度に読み込むプロジェクトの数の上限でもある。
const MAX_OPEN_FILES = 100;

const IDENTIFIER = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;

// サーバーは、読み込んであるプロジェクトの中からだけ参照を探す。別の tsconfig.json からの参照も
// 見つかるよう、シンボルの名前が書かれているファイルを、それぞれのプロジェクトから開いておく。
export async function selectReferenceScope({
  worktreePath,
  originPath,
  definitionPath,
  mentions,
}: ReferenceScopeQuery): Promise<ReferenceScope> {
  const workspacePackages = await loadWorkspacePackages(worktreePath);
  const candidates = await findCandidateFiles(
    worktreePath,
    definitionPath,
    mentions,
    workspacePackages,
  );
  const tsconfigFiles = new TsconfigFiles(worktreePath);
  // 定義が node_modules や標準ライブラリにあるときは、worktree のどこからでも使える。全体は
  // 読み込まず、起点と同じパッケージだけから探す。定義が worktree にあれば、そこに依存しない
  // ところに同じ名前が書かれていても、別のものを指している。
  const relevantFiles =
    definitionPath === null
      ? workspacePackages.filterSamePackageFiles(originPath, candidates)
      : Array.from(
          new Set([
            ...workspacePackages.filterDependentFiles(definitionPath, candidates),
            ...(await tsconfigFiles.filterDependentFiles(definitionPath, candidates)),
          ]),
        );
  const isNarrowed = definitionPath === null && relevantFiles.length < candidates.length;

  const { files, omittedProject } = await pickFilesFromEachProject(relevantFiles, tsconfigFiles);
  const requiredFiles = new Set([
    originPath,
    ...(definitionPath === null ? [] : [definitionPath]),
    ...files,
  ]);
  const solutions = await Promise.all(
    [originPath, definitionPath].map((filePath) =>
      filePath === null
        ? []
        : tsconfigFiles.createPrunedSolutions(filePath, Array.from(requiredFiles)),
    ),
  );
  const solutionByPath = new Map(solutions.flat().map((document) => [document.path, document]));
  return {
    documents: [
      ...solutionByPath.values(),
      ...(await Promise.all(Array.from(requiredFiles, readDocument))).filter(
        (document) => document !== null,
      ),
    ],
    truncated: isNarrowed || omittedProject,
  };
}

async function findCandidateFiles(
  worktreePath: string,
  definitionPath: string | null,
  mentions: readonly SymbolMention[],
  workspacePackages: WorkspacePackages,
): Promise<string[]> {
  const names = new Set(
    mentions.map(({ text }) => text).filter((text) => text !== "default" && IDENTIFIER.test(text)),
  );
  // default export の取り込みと、ファイルそのものの取り込みには、シンボルの名前が書かれない。
  const modulePaths = new Set(
    mentions.filter(({ text }) => text === "default").map((mention) => mention.path),
  );
  if (definitionPath !== null && (names.size === 0 || (await hasDefaultExport(definitionPath)))) {
    modulePaths.add(definitionPath);
  }
  const specifiers = Array.from(modulePaths).flatMap((modulePath) =>
    listModuleSpecifiers(modulePath, workspacePackages),
  );
  const [containing, importing] = await Promise.all([
    findFilesContainingNames(worktreePath, Array.from(names)),
    findFilesImportingModules(worktreePath, Array.from(new Set(specifiers))),
  ]);
  return Array.from(new Set([...containing, ...importing])).sort();
}

// 読み込むファイルを探すための目安。コメントなどに当たっても、余分に読み込むだけで結果は変わらない。
async function hasDefaultExport(filePath: string): Promise<boolean> {
  const content = (await readRegularFile(filePath))?.toString("utf-8") ?? "";
  return /\bexport\s+default\b|\bas\s+default\b/.test(content);
}

// モジュールを取り込むときに書かれる名前。index はディレクトリの名前でも、パッケージの入口は
// パッケージの名前でも取り込まれる。
function listModuleSpecifiers(modulePath: string, workspacePackages: WorkspacePackages): string[] {
  const { name: stem, dir: directory } = path.parse(modulePath);
  const packageName = workspacePackages.findPackageName(modulePath);
  return [
    stem,
    ...(stem === "index" ? [path.basename(directory)] : []),
    ...(packageName === null ? [] : [packageName]),
  ];
}

// どのプロジェクトも漏れなく開けるよう、プロジェクトごとに 1 つずつ、上限まで順に取る。1 つの
// tsconfig.json が references で複数のプロジェクトに分かれていることがあるので、1 つで打ち切らない。
async function pickFilesFromEachProject(
  filePaths: readonly string[],
  tsconfigFiles: TsconfigFiles,
): Promise<{ files: string[]; omittedProject: boolean }> {
  const filesByProject = new Map<string, string[]>();
  for (const filePath of filePaths) {
    // tsconfig.json の無いファイルは、それぞれが 1 つのプロジェクトになる。
    const project = (await tsconfigFiles.findNearestConfig(filePath)) ?? filePath;
    const files = filesByProject.get(project);
    if (files) {
      files.push(filePath);
    } else {
      filesByProject.set(project, [filePath]);
    }
  }
  const projects = Array.from(filesByProject.values());
  const longest = Math.max(0, ...projects.map((files) => files.length));
  const files = Array.from({ length: longest }, (_, index) =>
    projects.flatMap((projectFiles) => projectFiles.slice(index, index + 1)),
  ).flat();
  return {
    files: files.slice(0, MAX_OPEN_FILES),
    omittedProject: projects.length > MAX_OPEN_FILES,
  };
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
