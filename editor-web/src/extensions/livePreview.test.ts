// @vitest-environment jsdom
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { expect, it } from "vitest";
import { livePreview } from "./livePreview";
import { parsed } from "./testState";

/** Text of each line on screen, with the caret on the last line. */
function shownLines(doc: string): string[] {
  const view = new EditorView({
    parent: document.body,
    state: parsed(EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [markdown({ base: markdownLanguage }), livePreview],
    })),
  });
  const lines = Array.from(view.contentDOM.querySelectorAll(".cm-line"), (line) => line.textContent ?? "");
  view.destroy();
  return lines;
}

it("hides the space after a quote mark, so that wrapped lines start at the same place", () => {
  expect(shownLines("> a\n>b\n> > c\n>   d\n\nend")).toEqual(["a", "b", "c", "  d", "", "end"]);
  expect(shownLines("> [!note] title\n> body\n\nend").slice(1)).toEqual(["body", "", "end"]);
});

it("hides the space after a heading mark", () => {
  expect(shownLines("## a\n\nend")).toEqual(["a", "", "end"]);
});
