import { autocompletion, type Completion } from '@codemirror/autocomplete'
import { Braces, Columns2, Database, Link2, Table2, Type, Variable, type LucideIcon } from '@lucide/vue'
import { h, render } from 'vue'
import type { Kind } from '../types'
import { sqlCompletion } from './completion'
import type { Target } from './metadata'

const icons: Record<string, LucideIcon> = {
  class: Table2,
  property: Columns2,
  namespace: Database,
  interface: Link2,
  function: Braces,
  variable: Variable,
}

// CodeMirror owns these DOM nodes. Keep one detached template per symbol.
const templates = new Map<string, HTMLElement>()
function icon({ type = 'keyword' }: Completion) {
  let el = templates.get(type)
  if (!el) {
    el = document.createElement('span')
    el.className = 'sql-icon sql-' + type
    el.setAttribute('aria-hidden', 'true')
    render(h(icons[type] ?? Type, { size: 14 }), el)
    templates.set(type, el)
  }
  return el.cloneNode(true) as HTMLElement
}

export function editorCompletion(kind: Kind, target: () => Target | undefined, activateOnTyping = true) {
  return autocompletion({
    override: [sqlCompletion(kind, target)],
    activateOnTyping,
    activateOnTypingDelay: 75,
    interactionDelay: 0,
    icons: false,
    addToOptions: [{ position: 20, render: icon }],
  })
}
