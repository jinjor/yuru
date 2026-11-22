import type { YuruBridge } from "../shared/ipc";

declare global {
  interface Window {
    yuru: YuruBridge;
    __yuruWorktreeViewRenderCounts?: Record<string, number>;
  }
}

export {};
