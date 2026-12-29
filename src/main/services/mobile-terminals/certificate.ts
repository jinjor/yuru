import { X509Certificate } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { exec } from "../../infra/exec.js";

const VALID_DAYS = 365;
const RENEW_BEFORE_MS = 7 * 24 * 60 * 60 * 1000;

export async function loadCertificate(directory: string, address: string): Promise<string> {
  const filePath = path.join(directory, `${address}.pem`);
  if (fs.existsSync(filePath)) {
    const pem = await fs.promises.readFile(filePath, "utf-8");
    if (Date.parse(new X509Certificate(pem).validTo) - Date.now() > RENEW_BEFORE_MS) {
      return pem;
    }
  }
  await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
  const pem = await createCertificate(directory, address);
  const temporaryPath = `${filePath}.${process.pid}`;
  await fs.promises.writeFile(temporaryPath, pem, { mode: 0o600 });
  await fs.promises.rename(temporaryPath, filePath);
  return pem;
}

function createCertificate(directory: string, address: string): Promise<string> {
  return exec(
    "/usr/bin/openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-sha256",
      "-days",
      String(VALID_DAYS),
      "-subj",
      "/CN=Yuru",
      "-addext",
      `subjectAltName=IP:${address}`,
      "-addext",
      "extendedKeyUsage=serverAuth",
      "-keyout",
      "/dev/stdout",
      "-out",
      "/dev/stdout",
    ],
    directory,
  );
}
