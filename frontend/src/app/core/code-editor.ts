import { ChangeDetectionStrategy, Component, effect, ElementRef, input, model, OnDestroy, untracked, viewChild } from '@angular/core';
import { java } from '@codemirror/lang-java';
import { javascript } from '@codemirror/lang-javascript';
import { Compartment, EditorState } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorView } from '@codemirror/view';
import { basicSetup } from 'codemirror';

/** An editor for scripts. The path decides whether it colours Java or TypeScript. */
@Component({
  selector: 'q-code',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<div #host></div>',
  styles: ':host { display: block; border-top: 1px solid var(--q-line); } div { height: 100%; }',
})
export class CodeEditor implements OnDestroy {
  readonly value = model('');
  readonly readOnly = input(false);
  readonly label = input('Code');
  readonly path = input('');
  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
  private readonly mode = new Compartment();
  private view?: EditorView;

  constructor() {
    effect(() => {
      const value = this.value();
      const readOnly = this.readOnly();
      untracked(() => {
        const view = (this.view ??= this.create());
        if (view.state.doc.toString() !== value) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
        view.dispatch({ effects: this.mode.reconfigure(EditorState.readOnly.of(readOnly)) });
      });
    });
  }
  private create(): EditorView {
    const root = document.documentElement;
    const dark = root.dataset['theme'] ? root.dataset['theme'] === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    return new EditorView({
      parent: this.host().nativeElement,
      extensions: [
        basicSetup, this.path().endsWith('.java') ? java() : javascript({ typescript: true }), this.mode.of([]), ...(dark ? [oneDark] : []),
        EditorView.contentAttributes.of({ 'aria-label': this.label() }),
        EditorView.theme({ '&': { maxHeight: '70vh', fontSize: '13px' }, '.cm-scroller': { overflow: 'auto', minHeight: '160px' } }),
        EditorView.updateListener.of((u) => { if (u.docChanged) this.value.set(u.state.doc.toString()); }),
      ],
    });
  }
  ngOnDestroy(): void { this.view?.destroy(); }
}
