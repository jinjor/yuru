import { contextBridge, ipcRenderer } from "electron";
import type { YuruBridge } from "../shared/ipc.js";

// renderer に出す橋。channel 名と引数をそのまま main に渡し、command ごとの処理は持たない。
const bridge: YuruBridge = {
  invoke: (name, ...args) => ipcRenderer.invoke(name, ...args),
  send: (name, ...args) => {
    ipcRenderer.send(name, ...args);
  },
  on: (name, listener) => {
    const handler = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => {
      (listener as (...args: unknown[]) => void)(...args);
    };
    ipcRenderer.on(name, handler);
    return () => {
      ipcRenderer.removeListener(name, handler);
    };
  },
};

// iframe ではリンク操作だけを監視し、filesystem や PTY の API は本体にだけ公開する。
if (process.isMainFrame) {
  contextBridge.exposeInMainWorld("yuru", bridge);
  // YURU_SAVE_ENERGY=0 で起動したときだけ polling を従来の固定間隔に戻すスイッチ。
  // 省エネ方針で画面の鮮度がどう変わるか比較できるようにするためのもの。
  contextBridge.exposeInMainWorld("__yuruSaveEnergy", process.env.YURU_SAVE_ENERGY !== "0");
} else if (window.location.protocol === "yuru-preview:") {
  // preload の隔離された context で検証する。HTML からの click() / dispatchEvent() は
  // isTrusted=false なので受け付けず、URL を送る API も HTML 側には公開しない。
  const handleLink = (event: MouseEvent): void => {
    if (!event.isTrusted || (event.type === "click" ? event.button !== 0 : event.button !== 1)) {
      return;
    }
    const anchor = event
      .composedPath()
      .find(
        (node): node is Element =>
          node instanceof Element && (node.localName === "a" || node.localName === "area"),
      );
    const href =
      anchor?.getAttribute("href") ??
      anchor?.getAttributeNS("http://www.w3.org/1999/xlink", "href");
    if (!href || !URL.canParse(href, document.baseURI)) {
      return;
    }
    const url = new URL(href, document.baseURI);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return;
    }
    event.preventDefault();
    bridge.send("htmlPreview:openExternal", url.href);
  };
  window.addEventListener("click", handleLink, true);
  window.addEventListener("auxclick", handleLink, true);
}
