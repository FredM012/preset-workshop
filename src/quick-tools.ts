import type { PromptBlockDTO } from 'lumiverse-spindle-types'
import { agentBlockChanges } from './agent-changes.js'

export const QUICK_TOOLS_CSS = String.raw`
.workshop-header { gap: 12px; }
.workshop-header-actions { gap: 8px; }
.workshop-header-actions .workshop-text-button,
.workshop-header-actions .workshop-icon-button,
.workshop-header-actions .workshop-mini-button { height: 32px; min-width: 32px; border-color: transparent; border-radius: 6px; }
.workshop-header-actions [data-action="review-changes"] { border-color: var(--lumiverse-border, #3a3844); }
.workshop-header-actions [data-action="apply-drafts"]:not(:disabled) { background: var(--lumiverse-primary, #a9a1ea); color: var(--lumiverse-primary-contrast, #17151f); font-weight: 700; padding: 0 16px; }
.workshop-shell:not(.has-unsynced) [data-action="review-changes"] { display: none; }
.workshop-shell :focus-visible { outline: 2px solid var(--lumiverse-primary, #a9a1ea); outline-offset: 1px; }
.workshop-quick { width: min(680px, calc(100vw - 24px)); max-height: 80dvh; padding: 16px; overflow: auto; color: inherit; background: var(--lumiverse-bg, #17161c); border: 1px solid var(--lumiverse-border, #3a3844); border-radius: 10px; }
.workshop-quick::backdrop { background: rgb(0 0 0 / .6); }
.workshop-quick header { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 12px; }
.workshop-quick h2, .workshop-quick h3 { margin: 0; font-size: 14px; }
.workshop-quick section { border-top: 1px solid var(--lumiverse-border, #3a3844); padding: 12px 0; }
.workshop-quick button, .workshop-quick input { font: inherit; color: inherit; background: transparent; border: 1px solid var(--lumiverse-border, #3a3844); border-radius: 6px; padding: 6px 10px; }
.workshop-quick input, .workshop-quick li button { width: 100%; text-align: left; }
.workshop-quick ul { list-style: none; padding: 0; margin: 8px 0 0; display: grid; gap: 4px; }
.workshop-quick pre { margin: 4px 0; padding: 8px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; max-height: 180px; overflow: auto; border-left: 3px solid #d9706c; }
.workshop-quick pre + pre { border-left-color: #6fbf8b; }
`

/** Drop the unchanged opening and closing lines so long prompts show only the edited region. */
export function changedRegion(before: string, after: string): { before: string; after: string } {
  const a = before.split('\n'), b = after.split('\n')
  let start = 0, end = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  return { before: a.slice(start, a.length - end).join('\n'), after: b.slice(start, b.length - end).join('\n') }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}

function openDialog(root: HTMLElement, title: string): HTMLDialogElement {
  const dialog = el('dialog'), header = el('header'), close = el('button', 'Close')
  dialog.className = 'workshop-quick'
  dialog.setAttribute('aria-label', title)
  close.type = 'button'
  close.onclick = () => dialog.close()
  header.append(el('h2', title), close)
  dialog.append(header)
  dialog.addEventListener('close', () => dialog.remove())
  root.append(dialog)
  dialog.showModal()
  return dialog
}

export function showChanges(root: HTMLElement, before: readonly PromptBlockDTO[], after: readonly PromptBlockDTO[], open: (id: string) => void): void {
  const changes = agentBlockChanges([...before], [...after])
  const dialog = openDialog(root, 'Review changes')
  if (!changes.length) dialog.append(el('p', 'No prompt differences to show. Save the open editor to include its latest text.'))
  for (const change of changes) {
    const section = el('section')
    section.append(el('h3', `${change.name || 'Untitled'} (${change.kind})`))
    for (const field of change.fields) {
      const region = changedRegion(field.before, field.after)
      section.append(el('p', field.name), el('pre', region.before || '(nothing)'), el('pre', region.after || '(nothing)'))
    }
    if (change.after) {
      const go = el('button', 'Open prompt')
      go.type = 'button'
      go.onclick = () => { dialog.close(); open(change.id) }
      section.append(go)
    }
    dialog.append(section)
  }
}

export function showJump(root: HTMLElement, blocks: readonly PromptBlockDTO[], open: (id: string) => void): void {
  const dialog = openDialog(root, 'Jump to prompt')
  const input = el('input'), list = el('ul')
  input.type = 'search'
  input.placeholder = 'Type a name or some of its text'
  input.setAttribute('aria-label', 'Find a prompt')
  const render = () => {
    const query = input.value.trim().toLowerCase()
    list.replaceChildren(...blocks
      .filter(block => block.marker !== 'category' && `${block.name}\n${block.content}`.toLowerCase().includes(query))
      .slice(0, 30)
      .map(block => {
        const item = el('li'), pick = el('button', block.name || 'Untitled')
        pick.type = 'button'
        pick.onclick = () => { dialog.close(); open(block.id) }
        item.append(pick)
        return item
      }))
  }
  input.oninput = render
  input.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); list.querySelector('button')?.click() } }
  dialog.append(input, list)
  render()
  input.focus()
}
