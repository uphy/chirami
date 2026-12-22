// @vitest-environment jsdom
//
// main.ts sends edits to Swift 300 ms late. An external change that arrives in
// that window must not leave the screen and the file with different text.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";

// Not needed here, and they do not load without a real browser.
vi.mock("@excalidraw/excalidraw", () => ({}));
vi.mock("./extensions/mermaid", () => ({ mermaidExtension: [] }));

const sent: string[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div id="editor"></div>';
  window.webkit = {
    messageHandlers: { chirami: { postMessage: (m) => { if (m.type === "contentChanged") sent.push(m.text); } } },
  };
});

afterEach(() => {
  vi.useRealTimers();
});

it("does not report text that an external change has already replaced", async () => {
  await import("./main");
  window.chirami.setContent("- a\n- b\n");
  const view = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
  view.dispatch({ changes: { from: 4, insert: "\t" }, userEvent: "input.indent" });
  vi.advanceTimersByTime(80);
  window.chirami.setContent("- a\n- b\n- added elsewhere\n");
  vi.advanceTimersByTime(1000);
  // Whatever was reported last is what Swift writes to the file.
  expect(sent.at(-1) ?? view.state.doc.toString()).toBe(view.state.doc.toString());
});
