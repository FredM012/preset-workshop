type Edit = { name: string; content: string; role: string; enabled: boolean }
type Draft = { base: Edit; next: Edit }

const pick = (b: any): Edit => ({ name: b.name, content: b.content, role: b.role, enabled: b.enabled })
const same = (a: Edit, b: Edit) => JSON.stringify(a) === JSON.stringify(b)
const locked = (b: any) => b.isLocked || b.sealed

function el(tag: string, css = '', text = ''): any {
  const node = document.createElement(tag)
  node.style.cssText = css
  node.textContent = text
  return node
}

const box = 'background:var(--lumiverse-fill-subtle);color:var(--lumiverse-text);border:1px solid var(--lumiverse-border);border-radius:var(--lumiverse-radius);padding:6px 10px;font:inherit;'

// Word-level before/after comparison
function diffView(before: string, after: string) {
  const out = el('div', box + 'max-height:30vh;overflow:auto;white-space:pre-wrap')
  let a = before.split(/(\s+)/), b = after.split(/(\s+)/)
  if (a.length * b.length > 4e6) { a = before.split(/(\n)/); b = after.split(/(\n)/) }
  if (a.length * b.length > 4e6) { out.textContent = 'Too large to compare.'; return out }
  const t = Array.from({ length: a.length + 1 }, () => new Int32Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1])
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.append(a[i++]); j++ }
    else if (i < a.length && (j === b.length || t[i + 1][j] >= t[i][j + 1])) out.append(el('span', 'background:#c0392b55;text-decoration:line-through', a[i++]))
    else out.append(el('span', 'background:#27ae6055', b[j++]))
  }
  return out
}

// The editor rejects a save unless groups match the list order and radio categories have one prompt on
export function fixGroups(list: any[], edited: { has(id: string): boolean }) {
  let category: any = null
  const out = list.map((b: any) => {
    if (b.marker === 'category') { category = b; return { ...b, group: null } }
    if (b.group === null) category = null
    return { ...b, group: category?.id ?? null }
  })
  for (const c of out.filter(b => b.marker === 'category' && b.categoryMode === 'radio')) {
    const on = out.filter(b => b.group === c.id && b.enabled)
    const keep = on.find(b => edited.has(b.id)) ?? on[0]
    for (const b of on) if (b !== keep) b.enabled = false
  }
  return out
}

export function setup(ctx: any) {
  // Drafts are kept per preset, so closing the window does not lose them
  const drafts = new Map<string, Map<string, Draft>>()
  // AI state lives here so it survives switching prompts
  let connections: any[] = []
  let connectionId = ''
  let note = ''
  let redraw = () => {}
  type Turn = { role: string; content: string }
  type Answer = { history: Turn[]; prefill: string; busy: boolean; asked: string; reply: string; thought: string; text?: string; error?: string }
  const answers = new Map<string, Answer>()
  let prefill = ''
  let instructionText = ''
  let hud: any = null
  let hudKey = ''
  const paintHud = () => {
    const a = answers.get(hudKey)
    if (!hud) return
    const past = (a?.history ?? []).map(t => `${t.role === 'user' ? 'You' : 'Agent'}: ${t.content}\n\n`).join('')
    hud.textContent = !a ? 'The agent’s replies appear here.' :
      past + `You: ${a.asked}\n\n${a.thought ? `Thinking: ${a.thought}\n\n` : ''}Agent: ${a.reply}${a.busy ? ' ▌' : ''}${a.error ? `\nError: ${a.error}` : ''}`
    hud.scrollTop = hud.scrollHeight
  }
  let macros: Record<string, string> = {}
  let timer: any
  const waiting = new Map<string, (msg: any) => void>()
  const backups = new Map<string, any[]>()
  ctx.onBackendMessage((msg: any) => {
    if (msg.type === 'backup' || msg.type === 'backups') {
      waiting.get(msg.key)?.(msg)
      waiting.delete(msg.key)
      if (msg.list) backups.set(msg.key, msg.list)
      else note = msg.error ?? ''
      return redraw()
    }
    if (['load', 'prefill', 'macro'].includes(msg.type)) {
      if (msg.error) note = msg.error
      else {
        macros = msg.macros
        if (msg.type !== 'load') return msg.type === 'macro' ? redraw() : undefined
        prefill = msg.prefill
      }
      return redraw()
    }
    if (msg.type === 'connections') {
      connections = msg.list ?? []
      connectionId ||= (connections.find(c => c.isDefault) ?? connections[0])?.id ?? ''
      note = msg.error ?? (connections.length ? '' : 'No connections found.')
    } else if (msg.type === 'rewrite') {
      const a = answers.get(msg.key)
      if (!a) return
      a.reply += msg.token ?? ''
      a.thought += msg.thought ?? ''
      if (!msg.done) return paintHud()
      a.busy = false
      a.error = msg.error
      // Only a complete <prompt> block becomes a suggestion
      a.text = [...a.reply.matchAll(/<prompt>\n?([\s\S]*?)\n?<\/prompt>/g)].pop()?.[1]
    }
    redraw()
  })

  const toolbar = ctx.ui.registerPresetEditorToolbarItem({ id: 'open', ariaLabel: 'Preset Workshop' })
  const openButton = el('button', box, 'Open Workshop')
  openButton.onclick = open
  toolbar.root.appendChild(openButton)

  function open() {
    const state = ctx.ui.presetEditor.getState()
    if (!state.preset) return
    const presetId = state.preset.id
    const mine = drafts.get(presetId) ?? new Map<string, Draft>()
    drafts.set(presetId, mine)
    let selected: string | null = null
    ctx.sendToBackend({ type: 'connections' })
    ctx.sendToBackend({ type: 'load' })
    ctx.sendToBackend({ type: 'backups', key: presetId })

    const modal = ctx.ui.showModal({ title: `Workshop: ${state.preset.name}`, width: 1400, maxHeight: 900, persistent: false })
    const bar = el('div', 'position:sticky;top:0;z-index:1;background:var(--lumiverse-bg);display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px')
    const search = el('input', box + 'flex:1')
    search.placeholder = 'Search names and content'
    const apply = el('button', box)
    const discard = el('button', box, 'Discard drafts')
    const status = el('div', 'min-height:1.4em;margin-bottom:6px')
    const layout = el('div', 'display:flex;flex-wrap:wrap;gap:12px')
    const list = el('div', 'flex:1 1 220px;max-height:60vh;overflow:auto')
    const editor = el('div', 'flex:3 1 340px;display:flex;flex-direction:column;gap:8px')
    const close = el('button', box, '✕ Close')
    const restore = el('select', box)
    const fillRestore = () => {
      restore.replaceChildren(new Option('Restore backup…', ''))
      ;(backups.get(presetId) ?? []).forEach((s, i) => restore.append(new Option(new Date(s.at).toLocaleString(), String(i))))
    }
    // Restoring only creates drafts; Apply saves them
    restore.onchange = () => {
      const snapshot = backups.get(presetId)?.[Number(restore.value)]
      if (!restore.value || !snapshot) return
      mine.clear()
      for (const { id, ...old } of snapshot.blocks) {
        const current = blocks().find(b => b.id === id)
        if (current && !locked(current) && !same(pick(current), old)) mine.set(id, { base: pick(current), next: old })
      }
      status.textContent = `${mine.size} prompts restored as drafts. Review, then Apply.`
      renderList()
      renderEditor()
    }
    bar.append(close, search, apply, discard, restore)
    layout.append(list, editor)
    modal.root.append(bar, status, layout)

    const blocks = (): any[] => {
      const s = ctx.ui.presetEditor.getState()
      return s.preset?.id === presetId ? s.preset.blocks : []
    }
    const view = (b: any): Edit => mine.get(b.id)?.next ?? pick(b)

    function renderList() {
      const query = search.value.toLowerCase()
      list.replaceChildren()
      for (const b of blocks()) {
        const v = view(b)
        if (b.marker === 'category') {
          list.append(el('div', 'margin:10px 0 4px;font-weight:700;opacity:.7', v.name))
          continue
        }
        if (query && !`${v.name}\n${v.content}`.toLowerCase().includes(query)) continue
        const label = `${mine.has(b.id) ? '● ' : ''}${v.name}${v.enabled ? '' : ' (off)'}`
        const item = el('button', box + 'display:block;width:100%;text-align:left;margin-bottom:4px', label)
        if (b.id === selected) item.style.borderColor = 'var(--lumiverse-text)'
        item.onclick = () => { selected = b.id; renderList(); renderEditor() }
        list.append(item)
      }
      apply.textContent = `Apply (${mine.size})`
      apply.disabled = discard.disabled = mine.size === 0
    }

    // {{var::name}} references that no block defines
    function unknownVars(text: string): string[] {
      const defined = new Set(blocks().flatMap(b => (b.variables ?? []).map((v: any) => v.name)))
      const used = [...text.matchAll(/\{\{var::([^}:]+)/g)].map(m => m[1].trim())
      return [...new Set(used)].filter(name => !defined.has(name))
    }

    function renderEditor() {
      editor.replaceChildren()
      const b = blocks().find(x => x.id === selected)
      if (!b) return editor.append(el('div', 'opacity:.7', 'Pick a prompt on the left.'))

      const name = el('input', box)
      const role = el('select', box)
      for (const r of ['system', 'user', 'assistant', 'user_append', 'assistant_append']) role.append(new Option(r, r))
      const enabled = el('input')
      enabled.type = 'checkbox'
      const toggle = el('label', 'display:flex;gap:6px;align-items:center', 'Enabled')
      toggle.prepend(enabled)
      const content = el('textarea', box + 'height:40vh;resize:vertical;font-family:monospace')
      const info = el('div', 'font-size:.85em;opacity:.8')

      const v = view(b)
      name.value = v.name
      role.value = v.role
      enabled.checked = v.enabled
      content.value = v.content
      name.disabled = role.disabled = enabled.disabled = content.disabled = locked(b)

      const describe = () => {
        const missing = unknownVars(content.value)
        info.textContent = `${locked(b) ? 'Locked, read-only. ' : ''}About ${Math.ceil(content.value.length / 4)} tokens.` +
          (missing.length ? ` Unknown variables: ${missing.join(', ')}` : '')
      }
      const save = () => {
        const current = blocks().find(x => x.id === b.id)
        if (!current) return
        const base = mine.get(b.id)?.base ?? pick(current)
        const next = { name: name.value, role: role.value, enabled: enabled.checked, content: content.value }
        if (same(base, next)) mine.delete(b.id)
        else mine.set(b.id, { base, next })
        describe()
        renderList()
      }
      name.oninput = content.oninput = role.onchange = enabled.onchange = save
      describe()
      editor.append(name, role, toggle, content, info)
      const draft = mine.get(b.id)
      if (draft) {
        const changes = el('details')
        changes.append(el('summary', '', 'Changes since last save (before and after)'), diffView(draft.base.content, draft.next.content))
        editor.append(changes)
      }
      if (locked(b)) return

      const addMacro = (macroName: string, value: string | null) => ctx.sendToBackend({ type: 'macro', name: macroName, value })
      const key = `${presetId}:${b.id}`
      const answer = answers.get(key)
      const picker = el('select', box)
      for (const c of connections) picker.append(new Option(`${c.name} (${c.model})`, c.id))
      picker.value = connectionId
      picker.onchange = () => { connectionId = picker.value }
      const instruction = el('input', box)
      instruction.value = instructionText
      instruction.oninput = () => { instructionText = instruction.value }
      const starter = el('textarea', box + 'height:4em')
      starter.placeholder = 'Prefill (optional): the first words of the agent’s reply'
      starter.value = prefill
      starter.oninput = () => {
        prefill = starter.value
        clearTimeout(timer)
        timer = setTimeout(() => ctx.sendToBackend({ type: 'prefill', value: prefill }), 500)
      }
      instruction.placeholder = 'Tell the AI what to change, e.g. "make this shorter"'
      const ask = el('button', box, answer?.busy ? 'Working…' : 'Ask AI')
      ask.disabled = !!answer?.busy || !connectionId
      const send = (asked: string, start: string, history: Turn[]) => {
        answers.set(key, { history, prefill: start, busy: true, asked, reply: start, thought: '' })
        ctx.sendToBackend({ type: 'rewrite', key, connectionId, instruction: asked, prefill: start, history, content: content.value })
        renderEditor()
      }
      ask.onclick = () => {
        const asked = instruction.value.trim()
        if (!asked) return
        const last = answers.get(key)
        const history = !last ? [] : last.error ? last.history
          : [...last.history, { role: 'user', content: last.asked }, { role: 'assistant', content: last.reply }]
        instructionText = ''
        send(asked, prefill, history.slice(-12))
      }
      const stop = el('button', box, 'Stop')
      stop.disabled = !answer?.busy
      stop.onclick = () => ctx.sendToBackend({ type: 'stop', key })
      const retry = el('button', box, 'Retry')
      retry.disabled = !answer || answer.busy
      retry.onclick = () => send(answer!.asked, prefill, answer!.history)
      const fresh = el('button', box, 'New chat')
      fresh.disabled = !answer || answer.busy
      fresh.onclick = () => { answers.delete(key); renderEditor() }
      const controls = el('div', 'display:flex;gap:8px;flex-wrap:wrap')
      controls.append(ask, stop, retry, fresh)
      hud = el('div', box + 'max-height:30vh;min-height:6em;overflow:auto;white-space:pre-wrap')
      hudKey = key
      paintHud()
      editor.append(hud, picker, instruction, starter, controls, el('div', '', note))
      for (const [, n, value] of (answer?.busy ? '' : answer?.reply ?? '').matchAll(/<macro name="([a-z][a-z0-9_]*)">([\s\S]*?)<\/macro>/g)) {
        const create = el('button', box, `${n in macros ? 'Replace' : 'Create'} {{${n}}}: ${value}`)
        create.onclick = () => addMacro(n, value)
        editor.append(create)
      }
      const panel = el('details')
      panel.append(el('summary', '', `My macros (${Object.keys(macros).length})`))
      const newName = el('input', box)
      newName.placeholder = 'name: lowercase, numbers, _'
      const newValue = el('textarea', box + 'width:100%')
      newValue.placeholder = 'Text the macro becomes'
      const add = el('button', box, 'Save macro')
      add.onclick = () => /^[a-z][a-z0-9_]*$/.test(newName.value) && addMacro(newName.value, newValue.value)
      panel.append(newName, newValue, add)
      for (const [n, value] of Object.entries(macros)) {
        const remove = el('button', box, `Delete {{${n}}}`)
        remove.title = value
        remove.onclick = () => addMacro(n, null)
        panel.append(remove)
      }
      editor.append(panel)
      if (answer?.text) {
        const suggestion = el('textarea', box + 'height:25vh;font-family:monospace')
        suggestion.value = answer.text
        const use = el('button', box, 'Use as draft')
        use.onclick = () => { content.value = suggestion.value; save(); answer.text = undefined; renderEditor() }
        const drop = el('button', box, 'Dismiss')
        drop.onclick = () => { answer.text = undefined; renderEditor() }
        let marked = diffView(content.value, suggestion.value)
        suggestion.oninput = () => { const next = diffView(content.value, suggestion.value); marked.replaceWith(next); marked = next }
        editor.append(el('div', '', 'What changes: red is removed, green is added'), marked, el('div', '', 'AI suggestion'), suggestion, use, drop)
      }
    }

    apply.onclick = async () => {
      const now = new Map(blocks().map(b => [b.id, b]))
      const conflicts = [...mine].filter(([id, d]) => {
        const b = now.get(id)
        return !b || locked(b) || !same(pick(b), d.base)
      })
      if (conflicts.length) {
        status.textContent = `Not applied. Changed outside Workshop: ${conflicts.map(([, d]) => d.next.name).join(', ')}. Copy your text, then discard.`
        return
      }
      apply.disabled = true
      try {
        const saved: any = await new Promise(resolve => {
          waiting.set(presetId, resolve)
          setTimeout(() => resolve({ error: 'timed out' }), 10000)
          ctx.sendToBackend({ type: 'backup', key: presetId, blocks: blocks().map(b => ({ id: b.id, ...pick(b) })) })
        })
        if (saved.error) throw new Error(`Backup failed, nothing was changed: ${saved.error}`)
        await ctx.ui.presetEditor.updatePreset((preset: any) => ({
          ...preset,
          blocks: fixGroups(preset.blocks.map((b: any) => mine.has(b.id) ? { ...b, ...mine.get(b.id)!.next } : b), mine),
        }), { immediate: true })
        await ctx.ui.presetEditor.flush()
        mine.clear()
        status.textContent = 'Saved.'
      } catch (error: any) {
        status.textContent = `Save failed: ${error?.message ?? error}`
      }
      renderList()
      renderEditor()
    }
    discard.onclick = () => { mine.clear(); status.textContent = 'Drafts discarded.'; renderList(); renderEditor() }
    search.oninput = renderList

    redraw = () => { fillRestore(); renderEditor() }
    fillRestore()

    // Follow edits made in the preset editor while this window is open
    let seen = JSON.stringify(blocks())
    const unsubscribe = ctx.ui.presetEditor.onChange(() => {
      const now = JSON.stringify(blocks())
      if (now === seen) return
      seen = now
      renderList()
      renderEditor()
    })
    modal.onDismiss(() => { unsubscribe(); redraw = () => {} })
    close.onclick = () => modal.dismiss()
    const onKey = (e: any) => { if (e.key === 'Escape') modal.dismiss() }
    document.addEventListener('keydown', onKey)
    modal.onDismiss(() => document.removeEventListener('keydown', onKey))
    renderList()
    renderEditor()
  }
}
