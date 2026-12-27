import fs from "fs";
import path from "path";
import { isErrnoException } from "./errno.js";

export function readJsonFile(filePath: string): unknown {
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
  return JSON.parse(text);
}

export function writeJsonFile(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const writingPath = `${filePath}.${process.pid}.writing`;
  fs.writeFileSync(writingPath, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(writingPath, filePath);
}
