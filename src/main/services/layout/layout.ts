import path from "path";
import { Compile } from "typebox/compile";
import { LayoutState } from "../../../shared/layout.js";
import { readJsonFile, writeJsonFile } from "../../infra/json-file.js";
import { getYuruHome } from "../../yuru-paths.js";

const layoutStateValidator = Compile(LayoutState);

function getStorePath(): string {
  return path.join(getYuruHome(), "layout.json");
}

export class Layout {
  loadLayoutState(): LayoutState | null {
    const value = readJsonFile(getStorePath());
    return value !== null && layoutStateValidator.Check(value) ? value : null;
  }

  saveLayoutState(state: LayoutState): void {
    writeJsonFile(getStorePath(), state);
  }
}
