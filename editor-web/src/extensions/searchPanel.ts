import {
  SearchQuery,
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  selectMatches,
  setSearchQuery,
} from "@codemirror/search";
import { StateEffect } from "@codemirror/state";
import { EditorView, Panel, ViewUpdate, keymap, runScopeHandlers } from "@codemirror/view";

const showDetailsEffect = StateEffect.define<null>();

/**
 * Find bar with a single row: search field, next, previous. The panel that comes
 * with CodeMirror shows the replace field and the options as well, which covers a
 * quarter of a small note. Here they open with the button at the start of the row.
 */
export function createSearchPanel(view: EditorView): Panel {
  return new SearchPanel(view);
}

class SearchPanel implements Panel {
  readonly dom = document.createElement("div");
  private readonly searchField: HTMLInputElement;
  private readonly replaceField: HTMLInputElement;
  private readonly caseField: HTMLInputElement;
  private readonly regexpField: HTMLInputElement;
  private readonly wordField: HTMLInputElement;
  private readonly details = document.createElement("div");
  private readonly toggle: HTMLButtonElement;
  private query: SearchQuery;

  constructor(private readonly view: EditorView) {
    this.query = getSearchQuery(view.state);
    this.searchField = this.textField("search", "Find");
    this.replaceField = this.textField("replace", "Replace");
    this.caseField = this.checkbox("case");
    this.regexpField = this.checkbox("re");
    this.wordField = this.checkbox("word");
    // openSearchPanel looks for this attribute when it moves the focus here.
    this.searchField.setAttribute("main-field", "true");

    const readOnly = view.state.readOnly;
    const toggleLabel = view.state.phrase(readOnly ? "Search options" : "Replace and search options");
    this.toggle = this.iconButton("details", toggleLabel, "▸", () => this.showDetails(this.details.hidden));

    this.details.className = "cm-search-details";
    this.details.append(row(
      this.option(this.caseField, "match case"),
      this.option(this.regexpField, "regexp"),
      this.option(this.wordField, "by word"),
      this.button("select", "all", selectMatches),
    ));
    if (!readOnly) {
      this.details.append(row(
        this.replaceField,
        this.button("replace", "replace", replaceNext),
        this.button("replaceAll", "replace all", replaceAll),
      ));
    }

    this.dom.className = "cm-search";
    this.dom.addEventListener("keydown", (event) => this.keydown(event));
    this.dom.append(
      row(
        this.toggle,
        this.searchField,
        this.button("next", "next", findNext),
        this.button("prev", "previous", findPrevious),
        this.iconButton("close", view.state.phrase("close"), "×", () => closeSearchPanel(view)),
      ),
      this.details,
    );

    this.showQuery(this.query);
    // Options stay on after the panel is closed. Never apply one that is out of sight.
    this.showDetails(this.query.caseSensitive || this.query.regexp || this.query.wholeWord);
  }

  get pos(): number { return 80; }

  mount(): void {
    this.searchField.select();
  }

  update(update: ViewUpdate): void {
    for (const effect of update.transactions.flatMap((tr) => tr.effects)) {
      if (effect.is(setSearchQuery) && !effect.value.eq(this.query)) this.showQuery(effect.value);
      if (effect.is(showDetailsEffect)) {
        this.showDetails(true);
        (this.query.search ? this.replaceField : this.searchField).select();
      }
    }
  }

  private showDetails(shown: boolean): void {
    this.details.hidden = !shown;
    this.toggle.setAttribute("aria-expanded", String(shown));
  }

  private showQuery(query: SearchQuery): void {
    this.query = query;
    this.searchField.value = query.search;
    this.replaceField.value = query.replace;
    this.caseField.checked = query.caseSensitive;
    this.regexpField.checked = query.regexp;
    this.wordField.checked = query.wholeWord;
  }

  private readonly commit = (): void => {
    const query = new SearchQuery({
      search: this.searchField.value,
      replace: this.replaceField.value,
      caseSensitive: this.caseField.checked,
      regexp: this.regexpField.checked,
      wholeWord: this.wordField.checked,
    });
    if (query.eq(this.query)) return;
    this.query = query;
    this.view.dispatch({ effects: setSearchQuery.of(query) });
  };

  private keydown(event: KeyboardEvent): void {
    if (runScopeHandlers(this.view, event, "search-panel")) {
      event.preventDefault();
      return;
    }
    // Enter that confirms an IME conversion has another keyCode.
    if (event.keyCode !== 13) return;
    if (event.target === this.searchField) {
      event.preventDefault();
      (event.shiftKey ? findPrevious : findNext)(this.view);
    } else if (event.target === this.replaceField) {
      event.preventDefault();
      replaceNext(this.view);
    }
  }

  private textField(name: string, phrase: string): HTMLInputElement {
    const field = document.createElement("input");
    field.name = name;
    field.className = "cm-textfield";
    field.placeholder = this.view.state.phrase(phrase);
    field.setAttribute("aria-label", field.placeholder);
    field.addEventListener("change", this.commit);
    field.addEventListener("keyup", this.commit);
    return field;
  }

  private checkbox(name: string): HTMLInputElement {
    const field = document.createElement("input");
    field.type = "checkbox";
    field.name = name;
    field.addEventListener("change", this.commit);
    return field;
  }

  private option(field: HTMLInputElement, phrase: string): HTMLLabelElement {
    const label = document.createElement("label");
    label.append(field, this.view.state.phrase(phrase));
    return label;
  }

  private button(name: string, phrase: string, command: (view: EditorView) => boolean): HTMLButtonElement {
    const button = plainButton(name, "cm-button", () => command(this.view));
    button.textContent = this.view.state.phrase(phrase);
    return button;
  }

  private iconButton(name: string, label: string, icon: string, onClick: () => void): HTMLButtonElement {
    const button = plainButton(name, "cm-search-icon", onClick);
    button.title = label;
    button.setAttribute("aria-label", label);
    button.textContent = icon;
    return button;
  }
}

function plainButton(name: string, className: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.name = name;
  button.className = className;
  // Leaves the focus where it is. A click would take it away from the search field
  // without giving it to the button, and closing the panel could not return it to the note.
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", onClick);
  return button;
}

function row(...children: HTMLElement[]): HTMLElement {
  const element = document.createElement("div");
  element.className = "cm-search-row";
  element.append(...children);
  return element;
}

/** Opens the find bar with the replace field, for use without the mouse. */
function openReplace(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  openSearchPanel(view);
  view.dispatch({ effects: showDetailsEffect.of(null) });
  return true;
}

export const searchPanelKeymap = keymap.of([
  { key: "Mod-Alt-f", run: openReplace, scope: "editor search-panel" },
]);
