import path from "path";
import { getApplicationsDir } from "../../yuru-paths.js";

type CanUpdateYuru = { ok: true } | { ok: false; reason: string };

export interface RunningAppContext {
  platform: string;
  packaged: boolean;
  appPath: string;
}

export function canUpdateYuru(context: RunningAppContext): CanUpdateYuru {
  if (context.platform !== "darwin") {
    return { ok: false, reason: "Updating Yuru from here is supported on macOS only." };
  }
  if (!context.packaged) {
    return { ok: false, reason: "Yuru is running from a development build." };
  }

  const installedAppPath = path.join(
    getApplicationsDir(),
    "Yuru.app",
    "Contents",
    "Resources",
    "app",
  );
  if (path.resolve(context.appPath) !== path.resolve(installedAppPath)) {
    return { ok: false, reason: `Yuru is not running from ${installedAppPath}.` };
  }

  return { ok: true };
}
