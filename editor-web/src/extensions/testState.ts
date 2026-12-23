import { ensureSyntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

/**
 * `state` with a finished syntax tree, for tests. Creating a state parses for
 * 20 ms and keeps what it has by then, which on a busy machine may be nothing.
 */
export function parsed(state: EditorState): EditorState {
  ensureSyntaxTree(state, state.doc.length, 5000);
  // A state keeps its tree; the next one takes over what was parsed since.
  return state.update({}).state;
}
