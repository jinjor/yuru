import type { YuruBridge } from "../shared/ipc";
import type { RenderCounts } from "./renderCountHook";

declare global {
  interface Window {
    yuru: YuruBridge;
    __yuruTopicViewRenderCounts?: Record<string, number>;
    __yuruMeasureRenders?: boolean;
    __yuruRenderCounts?: RenderCounts;
    __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown;
  }
}

export {};
