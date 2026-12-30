import { StateEffect, StateField, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import styles from "./CodeEditor.module.css";

interface EditorFindMatch {
  from: number;
  to: number;
}

interface EditorFindState {
  activeIndex: number;
  matches: readonly EditorFindMatch[];
}

export const setEditorFindEffect = StateEffect.define<EditorFindState>();

const matchDecoration = Decoration.mark({ tagName: "mark", class: styles.findMatch });
const activeMatchDecoration = Decoration.mark({
  tagName: "mark",
  class: `${styles.findMatch} ${styles.active}`,
  attributes: { "aria-current": "true" },
});

export function createEditorFind(): Extension {
  return StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, transaction) {
      for (const effect of transaction.effects) {
        if (effect.is(setEditorFindEffect)) {
          return Decoration.set(
            effect.value.matches.map((match, index) =>
              (index === effect.value.activeIndex ? activeMatchDecoration : matchDecoration).range(
                match.from,
                match.to,
              ),
            ),
          );
        }
      }
      return transaction.docChanged ? value.map(transaction.changes) : value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
}

export function findEditorMatches(
  doc: Text,
  query: string,
  caseSensitive = false,
): EditorFindMatch[] {
  if (query.length === 0) {
    return [];
  }

  const rawText = doc.toString();
  const text = caseSensitive ? rawText : rawText.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: EditorFindMatch[] = [];
  let from = 0;
  while (from <= text.length - needle.length) {
    const found = text.indexOf(needle, from);
    if (found < 0) {
      break;
    }
    matches.push({ from: found, to: found + needle.length });
    from = found + needle.length;
  }
  return matches;
}
