import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";

import { TextInput } from "../../../src/renderer/lib/TextInput.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function renderTextInput(keys: string[]): HTMLInputElement {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root?.render(
      h(TextInput, { value: "", onChange: () => {}, onKeyDown: (event) => keys.push(event.key) }),
    );
  });
  const input = container.querySelector("input");
  if (!input) {
    throw new Error("TextInput did not render an input.");
  }
  return input;
}

function pressKey(input: HTMLInputElement, key: string, isComposing: boolean): void {
  act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, isComposing, bubbles: true }));
  });
}

test("TextInput は日本語入力の変換中のキーを onKeyDown に渡さず、変換していないときは渡す", () => {
  const keys: string[] = [];
  const input = renderTextInput(keys);

  pressKey(input, "ArrowDown", true);
  pressKey(input, "Enter", true);
  pressKey(input, "Escape", true);
  pressKey(input, "Enter", false);

  expect(keys).toEqual(["Enter"]);
});
