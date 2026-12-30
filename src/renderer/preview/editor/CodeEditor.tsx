import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { FindBar, type FindState } from "../FindBar";
import { createChangeTracker, setOriginalEffect } from "./changeGutter";
import { createEditorFind, findEditorMatches, setEditorFindEffect } from "./find";
import { loadLanguageExtension } from "./language";
import { createEditorThemeExtensions } from "./theme";
import styles from "./CodeEditor.module.css";

const WRITE_DEBOUNCE_MS = 500;

interface CodeEditorProps {
  path: string;
  originalContent: string;
  initialContent: string;
  onSave: (content: string) => void;
}

export function CodeEditor({ path, originalContent, initialContent, onSave }: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [documentVersion, setDocumentVersion] = useState(0);
  const [find, setFind] = useState<FindState | null>(null);
  const [findMatchCount, setFindMatchCount] = useState(0);
  const query = find?.query ?? "";
  const caseSensitive = find?.caseSensitive ?? false;
  const requestedActiveIndex = find?.activeIndex ?? 0;
  const hasFindQueryRef = useRef(query.length > 0);
  const previousFindTargetRef = useRef({ query: "", caseSensitive: false, activeIndex: 0 });
  const latestRef = useRef({ initialContent, originalContent, onSave });
  useLayoutEffect(() => {
    hasFindQueryRef.current = query.length > 0;
    latestRef.current = { initialContent, originalContent, onSave };
  }, [query, initialContent, originalContent, onSave]);

  const handleFindChange = useCallback((next: FindState | null): void => {
    setFind(next);
    if (next === null) {
      viewRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }

    let pendingContent: string | null = null;
    let writeTimer: ReturnType<typeof setTimeout> | null = null;

    const flushWrite = (): void => {
      if (writeTimer) {
        clearTimeout(writeTimer);
        writeTimer = null;
      }
      if (pendingContent === null) {
        return;
      }
      const content = pendingContent;
      pendingContent = null;
      latestRef.current.onSave(content);
    };

    const scheduleWrite = (content: string): void => {
      pendingContent = content;
      if (writeTimer) {
        clearTimeout(writeTimer);
      }
      writeTimer = setTimeout(flushWrite, WRITE_DEBOUNCE_MS);
    };

    const languageCompartment = new Compartment();

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: latestRef.current.initialContent,
        extensions: [
          lineNumbers(),
          history(),
          drawSelection(),
          highlightSpecialChars(),
          EditorView.lineWrapping,
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          createEditorThemeExtensions(),
          languageCompartment.of([]),
          createChangeTracker(latestRef.current.originalContent),
          createEditorFind(),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              scheduleWrite(update.state.doc.toString());
              if (hasFindQueryRef.current) {
                setDocumentVersion((version) => version + 1);
              }
            }
          }),
        ],
      }),
    });
    viewRef.current = view;

    let cancelled = false;
    const languagePromise = loadLanguageExtension(path);
    if (languagePromise) {
      void languagePromise.then((languageExtension) => {
        if (!cancelled) {
          view.dispatch({ effects: languageCompartment.reconfigure(languageExtension) });
        }
      });
    }

    return () => {
      cancelled = true;
      flushWrite();
      view.destroy();
      viewRef.current = null;
    };
  }, [path]);

  const appliedOriginalRef = useRef(originalContent);
  useEffect(() => {
    if (appliedOriginalRef.current === originalContent) {
      return;
    }
    appliedOriginalRef.current = originalContent;
    viewRef.current?.dispatch({ effects: setOriginalEffect.of(originalContent) });
  }, [originalContent]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) {
      return;
    }

    const matches = findEditorMatches(view.state.doc, query, caseSensitive);
    setFindMatchCount(matches.length);
    const activeIndex = Math.min(requestedActiveIndex, Math.max(matches.length - 1, 0));

    const previousTarget = previousFindTargetRef.current;
    const targetChanged =
      previousTarget.query !== query ||
      previousTarget.caseSensitive !== caseSensitive ||
      previousTarget.activeIndex !== activeIndex;
    previousFindTargetRef.current = { query, caseSensitive, activeIndex };

    const activeMatch = matches[activeIndex];
    const findEffect = setEditorFindEffect.of({ matches, activeIndex });
    view.dispatch({
      effects:
        targetChanged && activeMatch
          ? [findEffect, EditorView.scrollIntoView(activeMatch.from, { y: "center" })]
          : findEffect,
    });
  }, [requestedActiveIndex, documentVersion, query, caseSensitive]);

  return (
    <div className={styles.codeEditor}>
      <FindBar value={find} matchCount={findMatchCount} onChange={handleFindChange} />
      <div ref={hostRef} className={styles.codeEditorHost} />
    </div>
  );
}
