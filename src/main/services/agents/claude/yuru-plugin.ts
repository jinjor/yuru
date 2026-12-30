import fs from "node:fs";
import path from "node:path";
import { getYuruHome } from "../../../yuru-paths.js";

const MANIFEST = {
  name: "yuru",
  description: "Use Yuru to create task worktrees and start agent sessions.",
};

export function getYuruPluginDir(): string {
  return path.join(getYuruHome(), "plugin");
}

export async function installYuruPlugin(sourceSkillPath: string): Promise<void> {
  const pluginDir = getYuruPluginDir();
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
