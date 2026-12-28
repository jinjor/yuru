import path from "path";
import { readRegularFile } from "../../../infra/fs.js";
import { isPathWithin } from "../../../infra/path.js";
import { listPackageJsonFiles } from "./candidate-files.js";

interface WorkspacePackage {
  directory: string;
  name: string | null;
  dependencyNames: string[];
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

// worktree の中にある npm のパッケージと、その依存関係。
export class WorkspacePackages {
  private readonly packages: readonly WorkspacePackage[];

  constructor(packages: readonly WorkspacePackage[]) {
    // 入れ子のパッケージは、内側のものが先に見つかるようにする。
    this.packages = Array.from(packages).sort((a, b) => b.directory.length - a.directory.length);
  }

  // ファイルが属するパッケージの名前。
  findPackageName(filePath: string): string | null {
    return this.findPackage(filePath)?.name ?? null;
  }

  // filePath のパッケージの中か、それに直接か間接に依存するパッケージの中にあるファイルだけを
  // 残す。名前のあるパッケージの外にあるファイルは、どこから使われるか決められないので絞らない。
  filterDependentFiles(filePath: string, candidates: readonly string[]): string[] {
    const targetPackage = this.findPackage(filePath);
    if (!targetPackage || targetPackage.name === null) {
      return Array.from(candidates);
    }
    const dependents = this.collectDependents(targetPackage, targetPackage.name);
    return candidates.filter((candidate) => {
      const candidatePackage = this.findPackage(candidate);
      return candidatePackage !== null && dependents.has(candidatePackage);
    });
  }

  // filePath と同じパッケージの中にあるファイルだけを残す。
  filterSamePackageFiles(filePath: string, candidates: readonly string[]): string[] {
    const targetPackage = this.findPackage(filePath);
    return candidates.filter((candidate) => this.findPackage(candidate) === targetPackage);
  }

  private findPackage(filePath: string): WorkspacePackage | null {
    return this.packages.find(({ directory }) => isPathWithin(directory, filePath)) ?? null;
  }

  private collectDependents(
    targetPackage: WorkspacePackage,
    targetName: string,
  ): Set<WorkspacePackage> {
    const dependents = new Set([targetPackage]);
    const pendingNames = [targetName];
    for (let name = pendingNames.pop(); name !== undefined; name = pendingNames.pop()) {
      for (const workspacePackage of this.packages) {
        if (dependents.has(workspacePackage) || !workspacePackage.dependencyNames.includes(name)) {
          continue;
        }
        dependents.add(workspacePackage);
        if (workspacePackage.name !== null) {
          pendingNames.push(workspacePackage.name);
        }
      }
    }
    return dependents;
  }
}

export async function loadWorkspacePackages(worktreePath: string): Promise<WorkspacePackages> {
  const packageJsonPaths = await listPackageJsonFiles(worktreePath);
  const packages = await Promise.all(packageJsonPaths.map(readPackage));
  return new WorkspacePackages(packages.filter((entry) => entry !== null));
}

// 名前も依存も無い package.json は、モジュールの形式だけを決めるもので、パッケージの境目ではない。
async function readPackage(packageJsonPath: string): Promise<WorkspacePackage | null> {
  const manifest = parseManifest((await readRegularFile(packageJsonPath))?.toString("utf-8") ?? "");
  const dependencyNames = DEPENDENCY_FIELDS.flatMap((field) => {
    const dependencies = manifest[field];
    return typeof dependencies === "object" && dependencies !== null
      ? Object.keys(dependencies)
      : [];
  });
  const name = typeof manifest.name === "string" ? manifest.name : null;
  if (name === null && dependencyNames.length === 0) {
    return null;
  }
  return { directory: path.dirname(packageJsonPath), name, dependencyNames };
}

// テストの素材などの壊れた package.json は、無いものとして扱う。
function parseManifest(content: string): Record<string, unknown> {
  let manifest: unknown;
  try {
    manifest = JSON.parse(content);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return {};
    }
    throw error;
  }
  return typeof manifest === "object" && manifest !== null
    ? (manifest as Record<string, unknown>)
    : {};
}
