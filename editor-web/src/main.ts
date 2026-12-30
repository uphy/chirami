import { createEditor, setEditorContent, setEditorReadOnly, getEditorContext, closeSearch } from "./editor";
import { postToSwift, exposeApi } from "./bridge";
import { applyCapabilities } from "./capabilities";
import { debounce, setWindowActiveEffect } from "./extensions/utils";
import { applyFoldingFromLines } from "./extensions/foldMarkdown";
import { surroundAfterComposition } from "./extensions/keymap";
import { renumberAfterComposition } from "./extensions/orderedListRenumber";
import { pasteTransaction } from "./extensions/smartPaste";
import { Transaction } from "@codemirror/state";

const container = document.getElementById("editor")!;
let suppressChangeNotification = false;
let windowActive = false;

// The edited text that Swift does not know about yet.
let unsentText: string | null = null;

function sendUnsentText(): void {
  if (unsentText === null) return;
  const text = unsentText;
  unsentText = null;
  postToSwift({ type: "contentChanged", text });
}

const debouncedSendUnsentText = debounce(sendUnsentText, 300);

const view = createEditor(container, {
  // Guard is checked at call time so setContent echo-back is suppressed before debounce.
  onContentChanged: (text) => {
    if (suppressChangeNotification) return;
    unsentText = text;
    debouncedSendUnsentText();
  },
  onCursorChanged: debounce((offset, line) => {
    postToSwift({ type: "cursorChanged", offset, line });
  }, 1000),
  onScrollChanged: debounce((offset) => {
    postToSwift({ type: "scrollChanged", offset });
  }, 1000),
});

let compositionDepth = 0;
const POST_COMPOSITION_RETRY_LIMIT = 10;

function isCompositionActive(): boolean {
  return compositionDepth > 0 || view.composing;
}

function syncCompositionClass(): void {
  view.dom.classList.toggle("chirami-ime-composing", isCompositionActive());
}

// Does what had to wait for the end of a composition.
function finishComposition(): void {
  const surrounding = surroundAfterComposition(view);
  if (surrounding) view.dispatch(surrounding);
  const renumbering = renumberAfterComposition(view.state);
  if (renumbering) view.dispatch(renumbering);
  // livePreview defers rebuilds while IME composition is active. Trigger a no-op
  // transaction after composition ends so pending decorations are recomputed even
  // when no further document change occurs.
  view.dispatch({
    annotations: Transaction.userEvent.of("input.compose.flush"),
  });
}

function scheduleFinishComposition(attempt = 0): void {
  window.setTimeout(() => {
    if (isCompositionActive()) {
      if (attempt < POST_COMPOSITION_RETRY_LIMIT) {
        scheduleFinishComposition(attempt + 1);
      }
      return;
    }
    syncCompositionClass();
    finishComposition();
  }, 0);
}

function resetCompositionState(): void {
  compositionDepth = 0;
  syncCompositionClass();
  scheduleFinishComposition();
}

// Composition inside a table cell input is managed by its edit session;
// keep it out of the global (main editor) composition state.
function isFromTableCellInput(e: Event): boolean {
  return !!(e.target as HTMLElement | null)?.closest?.(".cm-table-cell-input");
}

let missedEndTimer: number | undefined;

view.contentDOM.addEventListener("compositionstart", (e) => {
  if (isFromTableCellInput(e)) return;
  window.clearTimeout(missedEndTimer);
  compositionDepth += 1;
  syncCompositionClass();
});

view.contentDOM.addEventListener("compositionend", (e) => {
  if (isFromTableCellInput(e)) return;
  resetCompositionState();
});

// WebKit can end a composition without a compositionend, for example when the
// text around it was redrawn. The text then arrives as "insertText", and
// CodeMirror's own workaround ends the composition 20 ms later.
view.contentDOM.addEventListener("beforeinput", (e) => {
  if (isFromTableCellInput(e)) return;
  if (e.inputType !== "insertText" || compositionDepth === 0) return;
  window.clearTimeout(missedEndTimer);
  missedEndTimer = window.setTimeout(() => {
    if (compositionDepth === 0 || view.composing) return;
    resetCompositionState();
    reportComposing(false);
  }, 30);
});

view.contentDOM.addEventListener("blur", () => {
  resetCompositionState();
});

// Tell Swift while any input in the page (editor, table cell, search field) is
// composing, so ESC goes to the IME to cancel the composition instead of
// hiding the note (NotePanel.sendEvent). WKWebView's hasMarkedText is not
// reliable here because WebKit tracks composition asynchronously.
let reportedComposing = false;
function reportComposing(composing: boolean): void {
  if (composing === reportedComposing) return;
  reportedComposing = composing;
  postToSwift({ type: "imeComposing", composing });
}
document.addEventListener("compositionstart", () => reportComposing(true), true);
document.addEventListener("compositionend", () => reportComposing(false), true);
window.addEventListener("blur", () => reportComposing(false));

// Recovery guard: on macOS, compositionend can be dropped when the IME is toggled
// via external tools like Karabiner Elements. If CodeMirror reports no active
// composition but our depth counter is still elevated, reset it so the
// chirami-ime-composing class (which hides selection) is cleared. A key that
// goes to the input method is no such case: view.composing is still false when
// a composition has started but has not changed the text yet.
view.contentDOM.addEventListener("keydown", (e) => {
  if (isFromTableCellInput(e)) return;
  if (e.isComposing || e.keyCode === 229) return;
  if (compositionDepth > 0 && !view.composing) {
    compositionDepth = 0;
    syncCompositionClass();
    finishComposition();
  }
}, true);

exposeApi({
  setContent: (text) => {
    if (unsentText !== null && unsentText !== text) {
      // The user edited the note before this change arrived. Unsaved edits win,
      // as in NoteContentModel.reloadIfNeeded; showing the new text here would
      // leave the screen and the file with different content.
      sendUnsentText();
      postToSwift({ type: "log", level: "warn", message: "External change conflicts with unsaved edits; keeping the edits" });
      return;
    }
    unsentText = null;
    suppressChangeNotification = true;
    try {
      setEditorContent(view, text);
    } finally {
      suppressChangeNotification = false;
    }
  },
  focus: () => { view.focus(); },
  setWindowActive: (active) => {
    if (windowActive === active) return;
    windowActive = active;
    view.dispatch({
      effects: setWindowActiveEffect.of(active),
    });
  },
  setReadOnly: (readOnly) => {
    setEditorReadOnly(view, readOnly);
  },
  closeSearch: () => {
    closeSearch(view);
  },
  setCapabilities: (caps) => {
    applyCapabilities(caps);
  },
  setCursorPosition: (offset) => {
    const docLength = view.state.doc.length;
    const clampedOffset = Math.min(offset, docLength);
    view.dispatch({ selection: { anchor: clampedOffset } });
  },
  setScrollPosition: (offset) => {
    view.scrollDOM.scrollTop = offset;
  },
  insertText: (text) => {
    view.dispatch(pasteTransaction(view.state, text));
  },
  setNotePath: (path) => {
    window.__chiramiNotePath = path;
  },
  applyFolding: (lines) => {
    applyFoldingFromLines(view, lines);
  },
  getEditorContext: () => getEditorContext(view),
});

(window as Window & { __chiramiWindowActive?: () => boolean }).__chiramiWindowActive = () => windowActive;

postToSwift({ type: "ready" });
