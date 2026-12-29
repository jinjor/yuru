import os from "node:os";

const LAN_INTERFACE_NAME = /^en\d+$/;
const LINK_LOCAL_PREFIX = "169.254.";

export function findLanAddress(): string | null {
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    if (!LAN_INTERFACE_NAME.test(name)) {
      continue;
    }
    for (const { family, address } of addresses ?? []) {
      if (family === "IPv4" && !address.startsWith(LINK_LOCAL_PREFIX)) {
        return address;
      }
    }
  }
  return null;
}
