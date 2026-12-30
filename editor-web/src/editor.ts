import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { HighlightStyle, foldGutter, syntaxHighlighting, indentUnit } from "@codemirror/language";
import { markdown } from "@codemirror/lang-markdown";
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import { languages } from "@codemirror/language-data";
import { search, searchKeymap, searchPanelOpen, closeSearchPanel } from "@codemirror/search";
import { Compartment, EditorState, MapMode, Prec } from "@codemirror/state";
import { EditorView, ViewUpdate, keymap, drawSelection, placeholder } from "@codemirror/view";
import { externalContentTransaction } from "./externalContent";
import { GFM } from "@lezer/markdown";
import { classHighlighter, tags } from "@lezer/highlight";
import { chiramiKeymap, openLink, openLinkAtPosition, tightListEnterKeymap, surroundSelectionHandler } from "./extensions/keymap";
import { Highlight, highlightTag } from "./extensions/highlight";
import { livePreview } from "./extensions/livePreview";
import { WikiLink } from "./extensions/wikilink";
import { tableExtension } from "./extensions/table";
import { mermaidExtension } from "./extensions/mermaid";
import { imageExtension } from "./extensions/image";
import { excalidrawExtension } from "./extensions/excalidraw";
import { detailsExtension } from "./extensions/details";
import { frontmatterExtension } from "./extensions/frontmatter";
import {
  markdownHeadingFold,
  markdownListFold,
  foldChangeListener,
  applyFoldingFromLines,
} from "./extensions/foldMarkdown";
import { foldedRanges } from "@codemirror/language";
import { createSearchPanel, searchPanelKeymap } from "./extensions/searchPanel";
import { smartPaste, plainPasteKeymap } from "./extensions/smartPaste";
import { listIndentSteps } from "./extensions/listIndent";
import { orderedListRenumber } from "./extensions/orderedListRenumber";
import { closeSlashMenu, isSlashMenuOpen, slashCommandExtension } from "./extensions/slashCommand";
import { foldGutterLineHover } from "./extensions/foldGutterHover";
import { cursorRevealField, windowActiveField } from "./extensions/utils";
import { postToSwift } from "./bridge";

// Heading font sizes and strikethrough must be set here as inline styles —
// classHighlighter CSS classes alone don't apply font-size to heading lines correctly.
// Use `class` for properties that need CSS variables (background, padding, etc.).
const markdownStyle = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "1.6em", fontWeight: "bold" },
  { tag: tags.heading2, fontSize: "1.4em", fontWeight: "bold" },
  { tag: tags.heading3, fontSize: "1.2em", fontWeight: "bold" },
  // H4 stays close to body size but is still a step above it; H5/H6 drop to the
  // muted colour so the lower levels remain distinguishable from plain text.
  { tag: tags.heading4, fontSize: "1.08em", fontWeight: "bold" },
  { tag: [tags.heading5, tags.heading6], fontWeight: "bold", color: "var(--chirami-muted)" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.monospace, class: "chirami-inline-code" },
  { tag: highlightTag, class: "cm-highlight" },
]);

// Compartment so Swift can toggle read-only mode at runtime (e.g. Ad-hoc Notes
// opened with --readonly, which have no save path).
const readOnlyCompartment = new Compartment();

export type EditorCallbacks = {
  onContentChanged: (text: string) => void;
  onCursorChanged: (offset: number, line: number) => void;
  onScrollChanged: (offset: number) => void;
};

type EditorContextResult = {
  file: string;
  selection: {
    text: string;
    from: { line: number; column: number };
    to: { line: number; column: number };
  };
  cursor: { line: number; column: number };
};

export function createEditor(parent: HTMLElement, callbacks: EditorCallbacks): EditorView {
  // Tracks the CodeMirror search panel open state. Mirrored to Swift via the
  // `searchPanelVisible` bridge message so NotePanel can route ESC to JS (close
  // the panel) instead of hiding the note window. Same pattern as `overlayVisible`.
  let searchPanelVisible = false;
  // True while ESC has an in-editor job (close the slash menu, clear the
  // selection). Mirrored to Swift via `editorEscapeActive` so NotePanel sends
  // ESC to JS instead of hiding the note.
  let escapeActive = false;
  const syncEscapeActive = (state: EditorState) => {
    const next = isSlashMenuOpen() || !state.selection.main.empty;
    if (next === escapeActive) return;
    escapeActive = next;
    postToSwift({ type: "editorEscapeActive", active: next });
  };

  const updateListener = EditorView.updateListener.of((update: ViewUpdate) => {
    if (update.docChanged) {
      callbacks.onContentChanged(update.state.doc.toString());
    }
    if (update.selectionSet) {
      const head = update.state.selection.main.head;
      const line = update.state.doc.lineAt(head).number;
      callbacks.onCursorChanged(head, line);
    }
    const nextSearchPanelVisible = searchPanelOpen(update.state);
    if (nextSearchPanelVisible !== searchPanelVisible) {
      searchPanelVisible = nextSearchPanelVisible;
      postToSwift({ type: "searchPanelVisible", visible: searchPanelVisible });
    }
    syncEscapeActive(update.state);
  });

  const scrollHandler = EditorView.domEventHandlers({
    scroll: (_event, view) => {
      callbacks.onScrollChanged(view.scrollDOM.scrollTop);
      return false;
    },
    mousedown: (event, view) => {
      if (event.button !== 0) return false;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
      const target = event.target;
      if (!(target instanceof Element)) {
        return false;
      }
      const clickedLink = target.closest(".cm-clickable-link");
      if (!(clickedLink instanceof Element)) return false;

      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos !== null && view.hasFocus) {
        const cursorLine = view.state.doc.lineAt(view.state.selection.main.head).number;
        const clickedLine = view.state.doc.lineAt(pos).number;
        if (clickedLine === cursorLine) {
          return false;
        }
      }

      const fallbackUrl = clickedLink instanceof HTMLAnchorElement
        ? clickedLink.getAttribute("href")
        : null;
      const opened = pos === null
        ? openLink(fallbackUrl)
        : openLinkAtPosition(view, pos, fallbackUrl);
      if (!opened) return false;

      event.preventDefault();
      return true;
    },
  });

  const state = EditorState.create({
    doc: "",
    extensions: [
      history(),
      search({ createPanel: createSearchPanel }),
      searchPanelKeymap,
      // Japanese labels for the search/replace panel. Keys match the phrase
      // strings that searchPanel.ts and the search extension pass to
      // `state.phrase(...)`.
      EditorState.phrases.of({
        Find: "検索",
        Replace: "置換",
        next: "次へ",
        previous: "前へ",
        all: "すべて",
        "match case": "大文字小文字",
        regexp: "正規表現",
        "by word": "単語単位",
        replace: "置換",
        "replace all": "すべて置換",
        close: "閉じる",
        "Search options": "検索の条件",
        "Replace and search options": "置換と検索の条件",
      }),
      indentUnit.of("\t"),
      EditorState.tabSize.of(3),
      readOnlyCompartment.of([]),
      Prec.highest(keymap.of(tightListEnterKeymap)),
      Prec.high(surroundSelectionHandler),
      keymap.of([
        ...plainPasteKeymap,
        ...chiramiKeymap,
        indentWithTab,
        ...defaultKeymap,
        ...historyKeymap,
        ...searchKeymap,
      ]),
      yamlFrontmatter({ content: markdown({ extensions: [GFM, Highlight, WikiLink], codeLanguages: languages }) }),
      syntaxHighlighting(classHighlighter),
      syntaxHighlighting(markdownStyle),
      EditorView.theme({
        ".cm-content": {
          fontFamily: "var(--chirami-font)",
          fontSize: "var(--chirami-font-size)",
        },
        ".cm-line": {
          fontFamily: "var(--chirami-font)",
        },
        ".cm-gutters": {
          background: "transparent",
          border: "none",
        },
        ".cm-gutter.cm-foldGutter": {
          width: "14px",
        },
        ".cm-foldGutter .cm-gutterElement": {
          padding: "0",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "12px",
          color: "var(--chirami-text)",
          cursor: "pointer",
          userSelect: "none",
        },
        ".cm-foldGutter .cm-gutterElement span": {
          opacity: "0",
          transition: "opacity 0.1s",
        },
        ".cm-foldGutter .cm-gutterElement.cm-fold-line-hovered span, .cm-foldGutter .cm-gutterElement:hover span": {
          opacity: "1",
        },
      }),
      drawSelection(),
      placeholder("Write something…"),
      EditorView.lineWrapping,
      windowActiveField,
      cursorRevealField,
      livePreview,
      markdownHeadingFold,
      markdownListFold,
      foldGutter(),
      foldChangeListener,
      foldGutterLineHover,
      tableExtension,
      mermaidExtension,
      imageExtension,
      excalidrawExtension,
      detailsExtension,
      frontmatterExtension,
      slashCommandExtension,
      smartPaste,
      orderedListRenumber,
      listIndentSteps,
      updateListener,
      scrollHandler,
      EditorView.contentAttributes.of({
        spellcheck: "false",
        autocorrect: "off",
        autocapitalize: "off",
      }),
    ],
  });

  const view = new EditorView({ state, parent });

  // Swift intercepts ESC and, when the search panel is open, re-dispatches a
  // synthetic Escape keydown on `document` (see NoteWebView.dispatchEscapeKey).
  // CodeMirror's searchKeymap Escape only fires while the search input is focused,
  // so we close the panel at the document level instead. The Excalidraw overlay
  // installs its own document keydown listener while open; if its overlay is
  // showing the search panel is closed, so `searchPanelOpen` guards against
  // interfering with that flow.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (closeSlashMenu()) {
      syncEscapeActive(view.state);
      e.preventDefault();
      return;
    }
    // ESC with a selection only clears it (Ctrl-G never reaches the editor
    // under Karabiner's Emacs rules); the next ESC hides the note.
    if (!view.state.selection.main.empty && !searchPanelOpen(view.state)) {
      view.dispatch({ selection: { anchor: view.state.selection.main.head }, userEvent: "select" });
      e.preventDefault();
      return;
    }
    if (!searchPanelOpen(view.state)) return;
    closeSearchPanel(view);
    e.preventDefault();
  });

  return view;
}

/**
 * Closes the CodeMirror search panel if it is open. Used by the host to reset
 * editor state when the note window is hidden, so the panel does not linger on
 * the next show. No-op when the panel is already closed.
 */
export function closeSearch(view: EditorView) {
  if (!searchPanelOpen(view.state)) return;
  closeSearchPanel(view);
}

export function setEditorContent(view: EditorView, text: string) {
  const tr = view.state.update(externalContentTransaction(view.state, text));
  const foldedLines: number[] = [];
  foldedRanges(view.state).between(0, view.state.doc.length, (from) => {
    // A fold starts at the end of its first line. Drop it when that line is gone.
    const start = tr.changes.mapPos(from, -1, MapMode.TrackDel);
    if (start !== null) foldedLines.push(tr.newDoc.lineAt(start).number);
  });
  view.dispatch(tr);
  // The folded part can have gained or lost lines, so fold it again.
  applyFoldingFromLines(view, foldedLines);
}

export function setEditorReadOnly(view: EditorView, readOnly: boolean) {
  view.dispatch({
    effects: readOnlyCompartment.reconfigure(
      readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : [],
    ),
  });
}

export function getEditorContext(view: EditorView): string {
  const state = view.state;
  const sel = state.selection.main;
  const head = sel.head;
  const line = state.doc.lineAt(head);
  const fromLine = state.doc.lineAt(sel.from);
  const toLine = state.doc.lineAt(sel.to);
  const context: EditorContextResult = {
    file: window.__chiramiNotePath ?? "",
    selection: {
      text: sel.empty ? "" : state.sliceDoc(sel.from, sel.to),
      from: { line: fromLine.number, column: sel.from - fromLine.from },
      to: { line: toLine.number, column: sel.to - toLine.from },
    },
    cursor: { line: line.number, column: head - line.from },
  };

  return JSON.stringify(context);
}
