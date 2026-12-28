import path from "path";
import { parse } from "jsonc-parser";
import { readRegularFile, statRegularFile } from "../../../infra/fs.js";
import type { OpenDocument } from "../../../infra/language-server/language-server.js";
import { isPathWithin } from "../../../infra/path.js";

const CONFIG_FILE_NAME = "tsconfig.json";

// worktree の中の tsconfig.json。1 回の範囲選びの間だけ使い、ディレクトリごとの有無と
// references を覚える。
export class TsconfigFiles {
  private readonly worktreePath: string;
  private readonly existenceByDirectory = new Map<string, Promise<boolean>>();
  private readonly referencedDirectories = new Map<string, Promise<string[]>>();

  constructor(worktreePath: string) {
    this.worktreePath = worktreePath;
  }

  // ファイルにいちばん近い tsconfig.json。無ければ null。
  async findNearestConfig(filePath: string): Promise<string | null> {
    return (await this.listAncestorConfigs(filePath))[0] ?? null;
  }

  // filePath より上の、ほかのプロジェクトを references でまとめている tsconfig.json を、
  // requiredPaths のどれかを含む references だけに絞った本文で返す。サーバーは参照を探すときに
  // これらをたどり、定義に依存するプロジェクトを名前が出てこないものまですべて読み込むため。
  async createPrunedSolutions(
    filePath: string,
    requiredPaths: readonly string[],
  ): Promise<OpenDocument[]> {
    // いちばん近いものはファイル自身のプロジェクトで、references は解析そのものに要る。
    const [, ...outerConfigs] = await this.listAncestorConfigs(filePath);
    const documents = await Promise.all(
      outerConfigs.map((configPath) => pruneReferences(configPath, requiredPaths)),
    );
    return documents.filter((document) => document !== null);
  }

  // references で filePath のプロジェクトに直接か間接に依存するプロジェクトの中にあるファイル
  // だけを残す。
  async filterDependentFiles(filePath: string, candidates: readonly string[]): Promise<string[]> {
    const targetConfig = await this.findNearestConfig(filePath);
    if (targetConfig === null) {
      return [];
    }
    const isDependent = await Promise.all(
      candidates.map(async (candidate) => {
        const config = await this.findNearestConfig(candidate);
        return config !== null && (await this.dependsOn(config, path.dirname(targetConfig)));
      }),
    );
    return candidates.filter((_, index) => isDependent[index]);
  }

  private async dependsOn(configPath: string, targetDirectory: string): Promise<boolean> {
    const visited = new Set<string>();
    const pending = [path.dirname(configPath)];
    for (let directory = pending.pop(); directory !== undefined; directory = pending.pop()) {
      if (directory === targetDirectory) {
        return true;
      }
      if (!visited.has(directory)) {
        visited.add(directory);
        pending.push(...(await this.listReferencedDirectories(directory)));
      }
    }
    return false;
  }

  private listReferencedDirectories(directory: string): Promise<string[]> {
    let referenced = this.referencedDirectories.get(directory);
    if (!referenced) {
      referenced = readTsconfig(path.join(directory, CONFIG_FILE_NAME)).then(
        (config) => config?.references.map(({ projectDirectory }) => projectDirectory) ?? [],
      );
      this.referencedDirectories.set(directory, referenced);
    }
    return referenced;
  }

  // 近い順。
  private async listAncestorConfigs(filePath: string): Promise<string[]> {
    const directories: string[] = [];
    let directory = path.dirname(filePath);
    while (isPathWithin(this.worktreePath, directory)) {
      directories.push(directory);
      directory = path.dirname(directory);
    }
    const existences = await Promise.all(directories.map((entry) => this.hasConfig(entry)));
    return directories
      .filter((_, index) => existences[index])
      .map((entry) => path.join(entry, CONFIG_FILE_NAME));
  }

  private hasConfig(directory: string): Promise<boolean> {
    let existence = this.existenceByDirectory.get(directory);
    if (!existence) {
      existence = statRegularFile(path.join(directory, CONFIG_FILE_NAME)).then(
        (stats) => stats !== null,
      );
      this.existenceByDirectory.set(directory, existence);
    }
    return existence;
  }
}

interface TsconfigContent {
  value: object;
  // references の 1 つずつと、それが指すプロジェクトのディレクトリ。
  references: { entry: unknown; projectDirectory: string }[];
}

// 読めないか、オブジェクトでなければ null。
async function readTsconfig(configPath: string): Promise<TsconfigContent | null> {
  const content = (await readRegularFile(configPath))?.toString("utf-8") ?? "";
  const value: unknown = parse(content, [], { allowTrailingComma: true });
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const { references } = value as { references?: unknown };
  return {
    value,
    references: (Array.isArray(references) ? references : []).flatMap(
      (entry: { path?: unknown } | null) => {
        if (typeof entry?.path !== "string") {
          return [];
        }
        const referencePath = path.resolve(path.dirname(configPath), entry.path);
        // path は、ディレクトリか、設定ファイルそのものを指す。
        const projectDirectory =
          path.extname(referencePath) === ".json" ? path.dirname(referencePath) : referencePath;
        return [{ entry, projectDirectory }];
      },
    ),
  };
}

// 絞るものが無ければ null。
async function pruneReferences(
  configPath: string,
  requiredPaths: readonly string[],
): Promise<OpenDocument | null> {
  const config = await readTsconfig(configPath);
  if (!config) {
    return null;
  }
  const kept = config.references.filter(({ projectDirectory }) =>
    requiredPaths.some((requiredPath) => isPathWithin(projectDirectory, requiredPath)),
  );
  if (kept.length === config.references.length) {
    return null;
  }
  return {
    path: configPath,
    languageId: "jsonc",
    text: JSON.stringify({ ...config.value, references: kept.map(({ entry }) => entry) }),
  };
}
