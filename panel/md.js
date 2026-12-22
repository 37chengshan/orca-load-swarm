// Just enough Markdown for agent replies. Everything is built as text nodes: nothing is parsed as HTML.
const Markdown = (() => {
  const el = (tag, text) => { const n = document.createElement(tag); if (text != null) n.textContent = text; return n }
  function inline(parent, text) {
    for (const part of text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)\s]+\))/)) {
      if (!part) continue
      const link = part.match(/^\[([^\]]+)\]\(/)
      if (part.startsWith('`') && part.endsWith('`') && part.length > 1) parent.append(el('code', part.slice(1, -1)))
      else if (part.startsWith('**') && part.endsWith('**') && part.length > 4) parent.append(el('strong', part.slice(2, -2)))
      else parent.append(link ? link[1] : part)
    }
    return parent
  }
  const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())

  return function render(source) {
    const root = el('div')
    root.className = 'md'
    const lines = String(source ?? '').split('\n')
    let i = 0
    while (i < lines.length) {
      const line = lines[i]
      if (!line.trim()) { i++; continue }
      if (line.trim().startsWith('```')) {
        const code = []
        for (i++; i < lines.length && !lines[i].trim().startsWith('```'); i++) code.push(lines[i])
        i++
        root.append(el('pre', code.join('\n')))
      } else if (/^#{1,6}\s/.test(line)) {
        root.append(inline(el('h4'), line.replace(/^#+\s+/, '')))
        i++
      } else if (/^\s*\|.*\|\s*$/.test(line)) {
        const table = el('table')
        for (let head = true; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) {
          if (/^[\s|:-]+$/.test(lines[i])) continue
          const tr = el('tr')
          for (const c of cells(lines[i])) tr.append(inline(el(head ? 'th' : 'td'), c))
          table.append(tr)
          head = false
        }
        const wrap = el('div')
        wrap.className = 'wide'
        wrap.append(table)
        root.append(wrap)
      } else if (/^\s*([-*]|\d+\.)\s/.test(line)) {
        const list = el(/^\s*\d/.test(line) ? 'ol' : 'ul')
        for (; i < lines.length && /^\s*([-*]|\d+\.)\s/.test(lines[i]); i++) list.append(inline(el('li'), lines[i].replace(/^\s*([-*]|\d+\.)\s+/, '')))
        root.append(list)
      } else {
        const p = el('p')
        for (let first = true; i < lines.length && lines[i].trim() && !/^(\s*([-*]|\d+\.)\s|#{1,6}\s|\s*```|\s*\|)/.test(lines[i]) || first; i++, first = false) {
          if (!first) p.append(el('br'))
          inline(p, lines[i])
        }
        root.append(p)
      }
    }
    return root
  }
})()
