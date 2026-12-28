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

export function setup(ctx: any) {
  // Drafts are kept per preset, so closing the window does not lose them
  const drafts = new Map<string, Map<string, Draft>>()
  // AI state lives here so it survives switching prompts
  let connections: any[] = []
  let connectionId = ''
  let note = ''
  let redraw = () => {}
  type Answer = { busy: boolean; asked: string; reply: string; thought: string; text?: string; error?: string }
  const answers = new Map<string, Answer>()
  let prefill = ''
  let instructionText = ''
  let hud: any = null
  let hudKey = ''
  const paintHud = () => {
    const a = answers.get(hudKey)
    if (!hud) return
    hud.textContent = !a ? 'The agent’s replies appear here.' :
      `You: ${a.asked}\n\n${a.thought ? `Thinking: ${a.thought}\n\n` : ''}Agent: ${a.reply}${a.busy ? ' ▌' : ''}${a.error ? `\nError: ${a.error}` : ''}`
    hud.scrollTop = hud.scrollHeight
  }
  ctx.onBackendMessage((msg: any) => {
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

    const modal = ctx.ui.showModal({ title: `Workshop: ${state.preset.name}`, width: 1400, maxHeight: 900, persistent: true })
    const bar = el('div', 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px')
    const search = el('input', box + 'flex:1')
    search.placeholder = 'Search names and content'
    const apply = el('button', box)
    const discard = el('button', box, 'Discard drafts')
    const status = el('div', 'min-height:1.4em;margin-bottom:6px')
    const layout = el('div', 'display:flex;flex-wrap:wrap;gap:12px')
    const list = el('div', 'flex:1 1 220px;max-height:60vh;overflow:auto')
    const editor = el('div', 'flex:3 1 340px;display:flex;flex-direction:column;gap:8px')
    const close = el('button', box, 'Close')
    bar.append(search, apply, discard, close)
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
      if (locked(b)) return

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
      starter.oninput = () => { prefill = starter.value }
      instruction.placeholder = 'Tell the AI what to change, e.g. "make this shorter"'
      const ask = el('button', box, answer?.busy ? 'Working…' : 'Ask AI')
      ask.disabled = !!answer?.busy || !connectionId
      ask.onclick = () => {
        if (!instruction.value.trim()) return
        answers.set(key, { busy: true, asked: instruction.value, reply: prefill, thought: '' })
        ctx.sendToBackend({ type: 'rewrite', key, connectionId, instruction: instruction.value, prefill, content: content.value })
        renderEditor()
      }
      hud = el('div', box + 'max-height:30vh;min-height:6em;overflow:auto;white-space:pre-wrap')
      hudKey = key
      paintHud()
      editor.append(hud, picker, instruction, starter, ask, el('div', '', note))
      if (answer?.text) {
        const suggestion = el('textarea', box + 'height:25vh;font-family:monospace')
        suggestion.value = answer.text
        const use = el('button', box, 'Use as draft')
        use.onclick = () => { content.value = suggestion.value; save(); answers.delete(key); renderEditor() }
        const drop = el('button', box, 'Dismiss')
        drop.onclick = () => { answers.delete(key); renderEditor() }
        editor.append(el('div', '', 'AI suggestion'), suggestion, use, drop)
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
        await ctx.ui.presetEditor.updatePreset((preset: any) => ({
          ...preset,
          blocks: preset.blocks.map((b: any) => mine.has(b.id) ? { ...b, ...mine.get(b.id)!.next } : b),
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

    redraw = renderEditor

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
    renderList()
    renderEditor()
  }
}
