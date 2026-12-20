import path from "path";
import { Compile } from "typebox/compile";
import { LayoutState } from "../../../shared/layout.js";
import { readJsonFile, writeJsonFile } from "../../infra/json-file.js";
import { getYuruHome } from "../../yuru-paths.js";

const layoutStateValidator = Compile(LayoutState);

function storePath(): string {
  return path.join(getYuruHome(), "layout.json");
}

// 仕切りをドラッグして決めたペインの大きさ。再起動しても同じ大きさで開くように残す。画面は
// 起動したときに 1 度だけ読むので、保存しても知らせない。
export class Layout {
  // 保存したペインの大きさ。まだ保存していないか、読めない形なら null (既定の大きさで開く)。
  loadLayoutState(): LayoutState | null {
    const value = readJsonFile(storePath());
    return value !== null && layoutStateValidator.Check(value) ? value : null;
  }

  saveLayoutState(state: LayoutState): void {
    writeJsonFile(storePath(), state);
  }
}
