import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// インストールと更新が扱う最小の Yuru.app。version で新旧を見分ける。
export function createApp(appPath: string, version: string): void {
  const contents = path.join(appPath, "Contents");
  const appDir = path.join(contents, "Resources", "app");
  fs.mkdirSync(path.join(contents, "MacOS"), { recursive: true });
  fs.mkdirSync(path.join(appDir, "bin"), { recursive: true });
  fs.copyFileSync("/usr/bin/true", path.join(contents, "MacOS", "Yuru"));
  fs.writeFileSync(
    path.join(contents, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Yuru</string>
<key>CFBundleIdentifier</key><string>dev.jinjor.yuru.test</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`,
  );
  fs.writeFileSync(path.join(appDir, "version"), version);
  fs.writeFileSync(path.join(appDir, "bin", "yuru"), `${version} launcher\n`);
}

export function signApp(appPath: string): void {
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", appPath], { stdio: "ignore" });
}

// Release に置くのと同じ形の zip にする。
export function archiveApp(appPath: string, archivePath: string): void {
  execFileSync("ditto", ["-c", "-k", "--keepParent", appPath, archivePath]);
}
