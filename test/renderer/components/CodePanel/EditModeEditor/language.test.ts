import assert from "node:assert/strict";
import { test } from "vitest";
import { EditorState } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { classHighlighter, highlightTree } from "@lezer/highlight";

import { loadLanguageExtension } from "../../../../../src/renderer/components/CodePanel/EditModeEditor/language.ts";

interface Highlighted {
  text: string;
  classes: string;
}

test("Dockerfile の編集時に命令をハイライトする", async () => {
  const paths = [
    "Dockerfile",
    "docker/Dockerfile",
    "docker/Dockerfile.dev",
    "docker/service.dockerfile",
  ];

  for (const path of paths) {
    const language = loadLanguageExtension(path);
    assert.ok(language, path);

    const state = EditorState.create({
      doc: "FROM node:24",
      extensions: [await language],
    });
    const highlighted: Highlighted[] = [];
    highlightTree(syntaxTree(state), classHighlighter, (from, to, classes) => {
      highlighted.push({ text: state.sliceDoc(from, to), classes });
    });

    assert.deepEqual(highlighted, [{ text: "FROM", classes: "tok-keyword" }], path);
  }
});

test(".proto の編集時にキーワードをハイライトする", async () => {
  const language = loadLanguageExtension("api/service.proto");
  assert.ok(language);

  const state = EditorState.create({
    doc: "message Foo {}",
    extensions: [await language],
  });
  const highlighted: Highlighted[] = [];
  highlightTree(syntaxTree(state), classHighlighter, (from, to, classes) => {
    highlighted.push({ text: state.sliceDoc(from, to), classes });
  });

  assert.deepEqual(highlighted, [
    { text: "message", classes: "tok-keyword" },
    { text: "Foo", classes: "tok-variableName" },
  ]);
});

test(".sql の編集時にキーワードをハイライトする", async () => {
  const language = loadLanguageExtension("db/schema.sql");
  assert.ok(language);

  const state = EditorState.create({
    doc: "SELECT 1",
    extensions: [await language],
  });
  const highlighted: Highlighted[] = [];
  highlightTree(syntaxTree(state), classHighlighter, (from, to, classes) => {
    highlighted.push({ text: state.sliceDoc(from, to), classes });
  });

  assert.deepEqual(highlighted, [
    { text: "SELECT", classes: "tok-keyword" },
    { text: "1", classes: "tok-number" },
  ]);
});

test(".tf / .tfvars の編集時にハイライトする", async () => {
  const tf = loadLanguageExtension("infra/main.tf");
  assert.ok(tf);

  const tfState = EditorState.create({
    doc: 'variable "name" {}',
    extensions: [await tf],
  });
  const tfHighlighted: Highlighted[] = [];
  highlightTree(syntaxTree(tfState), classHighlighter, (from, to, classes) => {
    tfHighlighted.push({ text: tfState.sliceDoc(from, to), classes });
  });

  assert.deepEqual(tfHighlighted.slice(0, 2), [
    { text: "variable", classes: "tok-keyword" },
    { text: '"', classes: "tok-string" },
  ]);

  const tfvars = loadLanguageExtension("infra/prod.tfvars");
  assert.ok(tfvars);

  const tfvarsState = EditorState.create({
    doc: 'region = "us-east-1"',
    extensions: [await tfvars],
  });
  const tfvarsHighlighted: Highlighted[] = [];
  highlightTree(syntaxTree(tfvarsState), classHighlighter, (from, to, classes) => {
    tfvarsHighlighted.push({ text: tfvarsState.sliceDoc(from, to), classes });
  });

  assert.deepEqual(tfvarsHighlighted[0], {
    text: "region",
    classes: "tok-propertyName tok-definition",
  });
});

test("C / C++ の拡張子 (.c .cpp .cc .hpp .h など) を lang-cpp でハイライトする", async () => {
  const paths = ["main.c", "app.cpp", "util.cc", "widget.hpp", "legacy.h", "mod.ixx"];

  for (const path of paths) {
    const language = loadLanguageExtension(path);
    assert.ok(language, path);

    const state = EditorState.create({
      doc: "int main() { return 0; }",
      extensions: [await language],
    });
    const highlighted: Highlighted[] = [];
    highlightTree(syntaxTree(state), classHighlighter, (from, to, classes) => {
      highlighted.push({ text: state.sliceDoc(from, to), classes });
    });

    assert.deepEqual(
      highlighted.slice(0, 2),
      [
        { text: "int", classes: "tok-typeName" },
        { text: "main", classes: "tok-variableName tok-definition" },
      ],
      path,
    );
  }
});

test(".m / .mm の編集時に Objective-C / Objective-C++ のキーワードをハイライトする", async () => {
  for (const path of ["ios/AppDelegate.m", "ios/CppBridge.mm"]) {
    const language = loadLanguageExtension(path);
    assert.ok(language, path);

    const state = EditorState.create({
      doc: "@interface AppDelegate : NSObject\n@end",
      extensions: [await language],
    });
    const highlighted: Highlighted[] = [];
    highlightTree(syntaxTree(state), classHighlighter, (from, to, classes) => {
      highlighted.push({ text: state.sliceDoc(from, to), classes });
    });

    assert.deepEqual(
      highlighted.filter(({ text }) => text === "@interface" || text === "@end"),
      [
        { text: "@interface", classes: "tok-keyword" },
        { text: "@end", classes: "tok-keyword" },
      ],
      path,
    );
  }
});

test("CMakeLists.txt / .cmake の編集時にコマンド・コメントをハイライトする", async () => {
  const paths = ["CMakeLists.txt", "src/CMakeLists.txt", "cmake/toolchain.cmake"];

  for (const path of paths) {
    const language = loadLanguageExtension(path);
    assert.ok(language, path);

    const state = EditorState.create({
      doc: "project(Foo)\n# a comment",
      extensions: [await language],
    });
    const highlighted: Highlighted[] = [];
    highlightTree(syntaxTree(state), classHighlighter, (from, to, classes) => {
      highlighted.push({ text: state.sliceDoc(from, to), classes });
    });

    assert.deepEqual(
      highlighted,
      [
        { text: "project", classes: "tok-variableName tok-definition" },
        { text: "(", classes: "tok-punctuation" },
        { text: ")", classes: "tok-punctuation" },
        { text: "# a comment", classes: "tok-comment" },
      ],
      path,
    );
  }
});

test(".json5 の編集時にコメント・引用符なしキーをハイライトする", async () => {
  const language = loadLanguageExtension("config/app.json5");
  assert.ok(language);

  const state = EditorState.create({
    doc: "{ // c\n  key: 1,\n  'a': [2,],\n}",
    extensions: [await language],
  });
  const highlighted: Highlighted[] = [];
  highlightTree(syntaxTree(state), classHighlighter, (from, to, classes) => {
    highlighted.push({ text: state.sliceDoc(from, to), classes });
  });

  assert.deepEqual(highlighted, [
    { text: "// c", classes: "tok-comment" },
    { text: "key", classes: "tok-propertyName" },
    { text: "1", classes: "tok-number" },
    { text: "'a'", classes: "tok-string tok-propertyName" },
    { text: "2", classes: "tok-number" },
  ]);
});
