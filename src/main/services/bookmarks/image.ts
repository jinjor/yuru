import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { getYuruHome } from "../../yuru-paths.js";

function getImagesDirectory(): string {
  return path.join(getYuruHome(), "bookmark-images");
}

const formats = new Map([
  ["image/png", { extension: ".png", label: "PNG" }],
  ["image/jpeg", { extension: ".jpg", label: "JPEG" }],
  ["image/gif", { extension: ".gif", label: "GIF" }],
  ["image/webp", { extension: ".webp", label: "WebP" }],
]);

export const supportedImageFormatLabels = [...formats.values()].map((format) => format.label);

const dataUrlPattern = /^data:([\w.+-]+\/[\w.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/;

export function saveBookmarkImage(dataUrl: string): string | null {
  const match = dataUrlPattern.exec(dataUrl);
  const format = match ? formats.get(match[1].toLowerCase()) : undefined;
  if (!match || !format) {
    return null;
  }
  const directory = getImagesDirectory();
  fs.mkdirSync(directory, { recursive: true });
  const filePath = path.join(directory, `${crypto.randomUUID()}${format.extension}`);
  fs.writeFileSync(filePath, Buffer.from(match[2], "base64"));
  return pathToFileURL(filePath).href;
}

export function getBookmarkImagePath(url: string): string | null {
  if (!URL.canParse(url)) {
    return null;
  }
  const parsed = new URL(url);
  if (parsed.protocol !== "file:") {
    return null;
  }
  const filePath = fileURLToPath(parsed);
  return path.dirname(filePath) === getImagesDirectory() ? filePath : null;
}

export function deleteBookmarkImage(url: string): void {
  const filePath = getBookmarkImagePath(url);
  if (!filePath) {
    return;
  }
  fs.rmSync(filePath, { force: true });
}
