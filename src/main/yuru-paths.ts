import os from "os";
import path from "path";

export function getYuruHome(): string {
  return process.env.YURU_HOME ?? path.join(os.homedir(), ".yuru");
}

export function getApplicationsDir(): string {
  return process.env.YURU_APPLICATIONS_DIR ?? path.join(os.homedir(), "Applications");
}
