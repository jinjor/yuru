import fs from "node:fs";
import path from "node:path";
import { getYuruHome } from "../../../yuru-paths.js";

// Claude は Agent Skills の標準の置き場所を読まない。Yuru の skill を plugin に包み、
// Yuru が起動する session にだけ --plugin-dir で渡す。
const MANIFEST = {
  name: "yuru",
  description: "Use Yuru to create task worktrees and start agent sessions.",
};

export function yuruPluginDir(): string {
  return path.join(getYuruHome(), "plugin");
}

export async function installYuruPlugin(sourceSkillPath: string): Promise<void> {
  const pluginDir = yuruPluginDir();
  const skillDir = path.join(pluginDir, "skills", "yuru");
  const manifestDir = path.join(pluginDir, ".claude-plugin");
  await Promise.all([
    fs.promises.mkdir(skillDir, { recursive: true }),
    fs.promises.mkdir(manifestDir, { recursive: true }),
  ]);
  await Promise.all([
    fs.promises.copyFile(sourceSkillPath, path.join(skillDir, "SKILL.md")),
    fs.promises.writeFile(
      path.join(manifestDir, "plugin.json"),
      `${JSON.stringify(MANIFEST, null, 2)}\n`,
    ),
  ]);
}
