// @vitest-environment jsdom
//
// main.ts sends edits to Swift 300 ms late. An external change that arrives in
// that window must not leave the screen and the file with different text.
import { foldedRanges } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

// Not needed here, and they do not load without a real browser.
vi.mock("@excalidraw/excalidraw", () => ({}));
vi.mock("./extensions/mermaid", () => ({ mermaidExtension: [] }));

let view: EditorView;
let sent: string[] = [];

beforeAll(async () => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div id="editor"></div>';
  window.webkit = {
    messageHandlers: { chirami: { postMessage: (m) => { if (m.type === "contentChanged") sent.push(m.text); } } },
  };
  await import("./main");
  view = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
});

beforeEach(() => {
  vi.advanceTimersByTime(1000);
  sent = [];
});

afterAll(() => {
  vi.useRealTimers();
});

it("keeps an edit that is not saved yet when an external change arrives", () => {
  window.chirami.setContent("- a\n- b\n");
  view.dispatch({ changes: { from: 4, insert: "\t" }, userEvent: "input.indent" });
  vi.advanceTimersByTime(80);
  window.chirami.setContent("- a\n- b\n- added elsewhere\n");
  vi.advanceTimersByTime(1000);
  // Whatever was reported last is what Swift writes to the file.
  expect(sent).toEqual(["- a\n\t- b\n"]);
  expect(view.state.doc.toString()).toBe("- a\n\t- b\n");
});

it("shows an external change once the edits are saved, without reporting it back", () => {
  window.chirami.setContent("- a\n");
  view.dispatch({ changes: { from: 3, insert: "b" }, userEvent: "input.type" });
  vi.advanceTimersByTime(1000);
  window.chirami.setContent("- ab\n- added elsewhere\n");
  vi.advanceTimersByTime(1000);
  expect(sent).toEqual(["- ab\n"]);
  expect(view.state.doc.toString()).toBe("- ab\n- added elsewhere\n");
});

it("keeps the same item folded when an external change moves it or adds to it", () => {
  const foldedText = () => {
    const texts: string[] = [];
    foldedRanges(view.state).between(0, view.state.doc.length, (from, to) => {
      texts.push(view.state.doc.lineAt(from).text + "|" + view.state.sliceDoc(from + 1, to));
    });
    return texts;
  };
  window.chirami.setContent("- a\n\t- b\n- c\n\t- d\n");
  window.chirami.applyFolding([1]);
  expect(foldedText()).toEqual(["- a|\t- b"]);
  window.chirami.setContent("- new\n\t- x\n- a\n\t- b\n\t- b2\n- c\n\t- d\n");
  expect(foldedText()).toEqual(["- a|\t- b\n\t- b2"]);
  window.chirami.setContent("- c\n\t- d\n");
  expect(foldedText()).toEqual([]);
});
