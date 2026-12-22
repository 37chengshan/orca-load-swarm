// The collaboration tab. Elements are kept by id and updated in place, so animations never restart on refresh.
const Swarm = (() => {
  const $ = (id) => document.getElementById(id)
  const SVG = 'http://www.w3.org/2000/svg'
  const svg = (tag, attrs = {}, parent) => { const n = document.createElementNS(SVG, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); parent?.append(n); return n }
  const el = (tag, className, text) => { const n = document.createElement(tag); if (className) n.className = className; if (text != null) n.textContent = text; return n }
  const still = matchMedia('(prefers-reduced-motion: reduce)')
  const STATE = { working: '在干活', waiting: '等你', done: '做完了', idle: '没动静' }
  const TYPE = { status: '动态', handoff: '交接', question: '提问', worker_done: '完成', escalation: '求助', prompt: '派活', say: '喊话', tool: '子代理', user: '我', tt: '我' }
  const isMe = (name) => name === 'me' || name === 'tt'
  const showName = (name) => (isMe(name) ? '我' : name)
  const KIND = { claude: 'Claude', antigravity: 'AGY', codex: 'Codex', omp: 'OMP', pi: 'Pi', gemini: 'Carbon', opencode: 'OpenCode' }
  const nodes = new Map(), edges = new Map(), items = new Map(), pendingRemove = new Set()
  let group = [], hideDone = false, all = [], picks = [], agents = [], feed = [], picked = null, more = null, seen = null, lastRemoved = null, undoTimer = 0, stageKey = ''
  const order = []
  /** Entrance animations must run once: a class left on replays every time the tab is shown again. */
  const once = (node, name) => { node.classList.add(name); node.addEventListener('animationend', () => node.classList.remove(name), { once: true }) }

  const ago = (at) => { const m = Math.max(0, Math.round((Date.now() - at) / 60000)); return m < 1 ? '刚刚' : m < 60 ? m + ' 分钟' : Math.round(m / 60) + ' 小时' }
  const clock = (at) => new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  const cut = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s)
  const byName = (name) => agents.find((a) => a.name === name)

  /** The agent's brand mark in a box of the given size, centred on 0,0. */
  function icon(kind, size, parent) {
    const mark = ICONS[kind]
    const g = svg('g', { transform: `translate(${-size / 2} ${-size / 2}) scale(${size / 24})`, class: 'brand' }, parent)
    if (!mark) svg('circle', { cx: 12, cy: 12, r: 5, fill: 'currentColor' }, g)
    else for (const d of mark.d) svg('path', { d, fill: mark.c, 'fill-rule': 'evenodd' }, g)
    return g
  }
  function badge(kind) {
    const s = svg('svg', { class: 'badge', viewBox: '-12 -12 24 24', role: 'img', 'aria-label': KIND[kind] ?? kind })
    icon(kind, 22, s)
    return s
  }

  /** One folder or all of them: everything below draws only what is in scope. */
  function scope() {
    // Hive members, their dispatchers, and peer bots collaborating with them are in the group.
    const members = all.filter((a) => a.hive || a.peer || all.some((c) => c.hive && c.parent === a.id))
    const places = [...new Set(members.map((a) => a.place))].sort()
    const on = picks.filter((p) => places.includes(p))
    const scoped = on.length ? members.filter((a) => on.includes(a.place)) : members
    group = scoped
    // Top-level peer bots stay visible; a finished dispatcher stays while someone it sent is still going.
    const stays = (a) => a.state !== 'done' || (a.peer && !a.parent) || scoped.some((c) => c.parent === a.id && c.state !== 'done')
    agents = hideDone ? scoped.filter(stays) : scoped
    $('hide-done').setAttribute('aria-checked', hideDone)
    $('done-count').textContent = scoped.filter((a) => !stays(a)).length
    const box = $('places'), key = places.join('|')
    if (box.dataset.key !== key) {
      box.dataset.key = key
      box.replaceChildren(...['', ...places].map((p) => {
        const option = el('li', '', p || '全部')
        option.setAttribute('role', 'option')
        option.tabIndex = -1
        option.dataset.value = p
        option.onclick = () => togglePlace(p)
        return option
      }))
    }
    for (const option of box.children) option.setAttribute('aria-selected', option.dataset.value ? on.includes(option.dataset.value) : !on.length)
    $('place-name').textContent = on.length > 1 ? on.length + ' 个文件夹' : on[0] ?? '全部'
    $('place-btn').title = on.join('、') || '看哪个文件夹'
    $('place-clear').hidden = !on.length
  }
  // ---- the folder menu ----
  const openMenu = (open) => {
    $('places').classList.toggle('open', open)
    $('place-btn').setAttribute('aria-expanded', open)
    if (open) $('places').querySelector('[aria-selected="true"]')?.focus({ preventScroll: true })
  }
  // Ticking a folder keeps the menu open so several can be picked; "全部" or × clears.
  const togglePlace = (p) => {
    picks = !p ? [] : picks.includes(p) ? picks.filter((x) => x !== p) : [...picks, p].sort()
    orca.plugin.request('ui', { places: picks })
    if (!p) openMenu(false)
    redraw()
  }
  $('place-clear').onclick = () => togglePlace('')
  $('place-btn').onclick = () => openMenu(!$('places').classList.contains('open'))
  $('place-btn').onkeydown = (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); openMenu(true) } }
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.pop')) openMenu(false) })
  $('places').onkeydown = (e) => {
    const options = [...$('places').children], i = options.indexOf(document.activeElement)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') options.at((i + (e.key === 'ArrowDown' ? 1 : -1)) % options.length).focus()
    else if (e.key === 'Enter' || e.key === ' ') { if (i >= 0) togglePlace(options[i].dataset.value) }
    else if (e.key === 'Escape' || e.key === 'Tab') { openMenu(false); if (e.key === 'Escape') $('place-btn').focus() }
    else return
    if (e.key !== 'Tab') e.preventDefault()
  }
  $('hide-done').onclick = () => { hideDone = !hideDone; delete saved[(picks.join('+') || '*') + '-@2']; orca.plugin.request('ui', { hideDone }); redraw() }
  function redraw() {
    scope()
    drawSummary()
    drawStage(true)
    drawChat()
  }

  /** The agents on screen, in the order they first appeared, so nobody trades places. */
  function cast() {
    const names = agents.map((a) => a.name)
    for (let i = order.length - 1; i >= 0; i--) if (!names.includes(order[i])) order.splice(i, 1)
    for (const n of names) if (!order.includes(n)) order.push(n)
    return order.slice(0, 120)
  }

  function makeNode(name) {
    const g = svg('g', { class: 'node', tabindex: 0, role: 'button', 'aria-label': name }, $('nodes'))
    const pop = svg('g', {}, g)
    once(pop, 'pop')
    svg('circle', { r: 21, class: 'ring' }, pop)
    svg('circle', { r: 16, class: 'core' }, pop)
    const mark = svg('g', {}, pop)
    const label = svg('text', { y: 36, class: 'who' }, g)
    label.textContent = fit(name, 14)
    // State without words: a spinning arc while working, a tick when done, a dot when it needs you.
    const tick = svg('g', { class: 'tick', transform: 'translate(15 -15)' }, pop)
    svg('circle', { r: 7 }, tick)
    svg('path', { d: 'M-3 0l2 2 4-4' }, tick)
    svg('circle', { cx: 15, cy: -15, r: 5, class: 'ask' }, pop)
    if (!isMe(name)) {
      const del = svg('g', { class: 'del', transform: 'translate(-15 -15)', role: 'button', 'aria-label': '删除 ' + name }, pop)
      svg('circle', { r: 7.5 }, del)
      svg('path', { d: 'M-2.6 -2.6l5.2 5.2M2.6 -2.6l-5.2 5.2' }, del)
      del.addEventListener('pointerdown', (e) => e.stopPropagation())
      del.addEventListener('click', (e) => { e.stopPropagation(); removeNode(name) })
    }
    const node = { g, mark, kind: null, x: 0, y: 0, dragged: false }
    drag(name, node)
    g.addEventListener('click', () => { if (!node.dragged && !isMe(name)) show(name) })
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!isMe(name)) show(name) }
      else if (e.key === 'F2' && !isMe(name)) { e.preventDefault(); show(name); setTimeout(() => startRename(), 0) }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && !isMe(name)) { e.preventDefault(); removeNode(name) }
    })
    return node
  }

  function hideUndo() {
    clearTimeout(undoTimer)
    lastRemoved = null
    $('undo').hidden = true
  }
  async function removeNode(name) {
    const a = byName(name)
    if (!a) return
    const id = a.id
    pendingRemove.add(id)
    if (picked === name) { const back = from; close(); $(back).hidden = false }
    all = all.filter((x) => x.id !== id).map((x) => (x.parent === id ? { ...x, parent: undefined } : x))
    for (const map of Object.values(saved)) if (map && typeof map === 'object') delete map[name]
    redraw()
    try {
      const res = await orca.plugin.request('remove', { id, name })
      if (res?.ui?.pos) saved = res.ui.pos
      if (Array.isArray(res?.agents)) all = res.agents.filter((x) => !pendingRemove.has(x.id))
      lastRemoved = { ids: res?.ids ?? [id], name, entries: res?.entries ?? [], pos: res?.pos ?? {} }
      $('undo-text').textContent = '已删除「' + name + '」'
      $('undo').hidden = false
      clearTimeout(undoTimer)
      undoTimer = setTimeout(hideUndo, 6000)
    } finally {
      pendingRemove.delete(id)
      redraw()
    }
  }
  $('undo-btn').onclick = async () => {
    const snap = lastRemoved
    if (!snap) return
    hideUndo()
    try {
      const res = await orca.plugin.request('restore', snap)
      if (res?.ui?.pos) saved = res.ui.pos
      if (Array.isArray(res?.agents)) all = res.agents
      redraw()
    } catch {}
  }

  // ---- the grid: adaptive 4..8 columns (more nodes -> smaller scale, more cols & rows visible) ----
  const W = 90, H = 80
  let cols = 4
  const pickCols = (count) => (count <= 12 ? 4 : count <= 20 ? 5 : count <= 30 ? 6 : count <= 42 ? 7 : 8)
  const colOrder = (n) => {
    const mid = Math.floor((n - 1) / 2), out = []
    for (let d = 0; out.length < n; d++) {
      if (mid - d >= 0 && !out.includes(mid - d)) out.push(mid - d)
      if (mid + d < n && !out.includes(mid + d)) out.push(mid + d)
    }
    return out
  }
  const at = (c, r) => ({ x: c * W + W / 2, y: r * H + 32 })
  let saved = {}
  /** Width-aware shortening: a Chinese character is about two Latin ones. */
  const fit = (text, max) => {
    let used = 0, out = ''
    for (const ch of text) {
      used += ch.charCodeAt(0) > 255 ? 2 : 1
      if (used > max) return out + '…'
      out += ch
    }
    return out
  }
  const slots = () => {
    const base = (picks.join('+') || '*') + (hideDone ? '-' : '')
    const key = cols === 4 ? base + '@2' : base + '@c' + cols
    return (saved[key] ??= {})
  }
  /** A node keeps its cell for good; a newcomer takes the first free one (dispatchers on the top row). */
  function place_(name, taken) {
    const own = slots()[name] ?? (name === 'me' ? slots().tt : undefined)
    if (own && own[0] < cols && !taken.has(own.join())) return own
    const colsSeq = colOrder(cols)
    for (let r = isMe(name) ? 0 : byName(name)?.parent ? 2 : 1; ; r++) {
      for (const c of colsSeq) if (!taken.has(c + ',' + r)) return [c, r]
    }
  }

  function drawStage(force = false) {
    const names = cast()
    if (names.length) names.unshift('me')
    const key = names.map((n) => {
      const a = byName(n)
      return n + ':' + (a?.state ?? '') + ':' + (a?.kind ?? '') + ':' + (a?.parent ?? '') + ':' + (a?.peerWith?.join(',') ?? '')
    }).join('|') + '#' + feed.length + ':' + (feed[0]?.id ?? '')
    if (!force && key === stageKey) return
    stageKey = key
    cols = pickCols(names.length)
    $('stage').dataset.dense = cols > 4 ? 'true' : 'false'
    for (const [name, n] of nodes) if (!names.includes(name)) { n.g.remove(); nodes.delete(name) }
    const taken = new Set()
    let rows = 1
    const rank = (name) => {
      if (isMe(name)) return 0
      const a = byName(name)
      if (!a?.parent) return 1
      return a.state === 'done' ? 3 : 2
    }
    for (const name of [...names].sort((a, b) => Number(!(slots()[a] ?? (a === 'me' && slots().tt))) - Number(!(slots()[b] ?? (b === 'me' && slots().tt))) || rank(a) - rank(b))) {
      const n = nodes.get(name) ?? nodes.set(name, makeNode(name)).get(name)
      const cell = place_(name, taken)
      taken.add(cell.join())
      slots()[name] = cell
      rows = Math.max(rows, cell[1] + 1)
      if (!n.held) move(n, at(...cell))
      const a = byName(name)
      const kind = a?.kind ?? ''
      if (isMe(name)) { if (n.kind !== 'me') { n.kind = 'me'; svg('text', { class: 'me-mark' }, n.mark).textContent = '我'; n.g.querySelector('.who').textContent = '我' } }
      else {
        if (n.kind !== kind) { n.kind = kind; n.mark.replaceChildren(); icon(kind, 18, n.mark) }
        n.g.querySelector('.who').textContent = fit(name, cols >= 7 ? 10 : 12)
      }
      n.g.dataset.state = a?.state ?? 'idle'
      n.g.setAttribute('aria-label', showName(name) + '，' + STATE[a?.state ?? 'idle'])
    }
    resize(rows)
    drawEdges()
    $('stage').toggleAttribute('hidden', !names.length)
  }
  function move(n, p) {
    n.x = p.x
    n.y = p.y
    n.g.style.transform = `translate(${p.x}px, ${p.y}px)`
  }
  const resize = (rows) => {
    const s = $('stage')
    s.setAttribute('viewBox', '0 0 ' + cols * W + ' ' + rows * H)
    s.style.maxWidth = Math.round(cols * 72) + 'px'
    s.style.backgroundSize = (100 / cols) + '% ' + (100 / Math.max(1, rows)) + '%'
  }

  function drag(name, n) {
    n.g.addEventListener('pointerdown', (e) => {
      if (e.button) return
      const stage = $('stage'), toStage = stage.getScreenCTM().inverse()
      const where = (ev) => new DOMPoint(ev.clientX, ev.clientY).matrixTransform(toStage)
      const start = where(e), from = { x: n.x, y: n.y }, rows = Number(stage.getAttribute('viewBox').split(' ')[3]) / H
      n.dragged = false
      const onMove = (ev) => {
        const p = where(ev), dx = p.x - start.x, dy = p.y - start.y
        if (!n.dragged && Math.hypot(dx, dy) < 6) return
        if (!n.dragged) { n.dragged = n.held = true; n.g.classList.add('held'); stage.classList.add('grid'); resize(rows + 1) }
        move(n, { x: from.x + dx, y: from.y + dy })
        drawEdges()
      }
      const onUp = () => {
        removeEventListener('pointermove', onMove)
        removeEventListener('pointerup', onUp)
        removeEventListener('pointercancel', onUp)
        if (!n.held) return
        n.held = false
        n.g.classList.remove('held')
        stage.classList.remove('grid')
        const cell = [Math.max(0, Math.min(cols - 1, Math.floor(n.x / W))), Math.max(0, Math.min(rows, Math.floor(n.y / H)))]
        // Dropping onto someone swaps places.
        const other = Object.keys(slots()).find((k) => k !== name && nodes.has(k) && slots()[k].join() === cell.join())
        if (other) slots()[other] = slots()[name]
        slots()[name] = cell
        drawStage(true)
        orca.plugin.request('ui', { pos: saved })
      }
      addEventListener('pointermove', onMove)
      addEventListener('pointerup', onUp)
      addEventListener('pointercancel', onUp)
    })
  }

  function drawEdges() {
    // Lines: who dispatched whom (from the roster), and who talked (from the messages).
    const pairs = new Map()
    const link = (from, to, at, live) => {
      if (from === to || !nodes.has(from) || !nodes.has(to)) return
      const key = [from, to].sort().join('\n')
      const p = pairs.get(key) ?? { from, to, count: 0, at: 0, live: false }
      p.count++
      p.at = Math.max(p.at, at)
      p.live ||= live
      pairs.set(key, p)
    }
    const fallbackLead = agents.find((p) => !p.hive && !p.parent)
    for (const a of agents) {
      const boss = (a.parent && agents.find((p) => p.id === a.parent)) || (a.hive && fallbackLead && fallbackLead.id !== a.id ? fallbackLead : null)
      if (boss) link(boss.name, a.name, a.since, a.state === 'working')
      else if (!a.hive) link('me', a.name, a.since, a.state === 'working')
      for (const pName of a.peerWith ?? []) link(a.name, pName, a.since, a.state === 'working')
    }
    for (const m of feed) {
      if (m.type === 'queue') continue
      const from = isMe(m.from) ? 'me' : m.from
      const to = isMe(m.to) ? 'me' : m.to
      if (from === 'me' && byName(to)?.hive) continue
      link(from, to, m.at, false)
    }
    for (const [key, path] of edges) if (!pairs.has(key)) { path.remove(); edges.delete(key) }
    for (const [key, p] of pairs) {
      const path = edges.get(key) ?? edges.set(key, svg('path', { class: 'edge' }, $('edges'))).get(key)
      path.setAttribute('d', curve(p.from, p.to))
      path.classList.toggle('flow', p.live || Date.now() - p.at < 600000)
    }
  }

  /**
   * From the upper node's side into the gap between columns, down it, then along the gap above
   * the other node's row and into its top. Labels sit inside cells, so no line crosses text,
   * and lines from one dispatcher share a trunk instead of crossing.
   */
  function curve(from, to) {
    let a = nodes.get(from), b = nodes.get(to), back = false
    if (a.y > b.y) { [a, b] = [b, a]; back = true }
    const above = b.y - 32
    let points
    if (Math.abs(a.y - b.y) < 1) {
      // Same-row links leave from the node's side (straight if adjacent, via the lower gap if skipping a column)
      // so they never merge onto the incoming top rail from the row above.
      const side = b.x > a.x ? 1 : -1
      if (Math.abs(b.x - a.x) <= W + 1) points = [[a.x + side * 21, a.y], [b.x - side * 21, b.y]]
      else {
        const gapA = a.x + side * W / 2, gapB = b.x - side * W / 2, below = a.y + 44
        points = [[a.x + side * 21, a.y], [gapA, a.y], [gapA, below], [gapB, below], [gapB, b.y], [b.x - side * 21, b.y]]
      }
    } else {
      const side = b.x > a.x || (b.x === a.x && a.x < W) ? 1 : -1
      const gap = a.x + side * W / 2
      points = [[a.x + side * 21, a.y], [gap, a.y], [gap, above], [b.x, above], [b.x, b.y - 21]]
    }
    if (back) points.reverse()
    // Rounded corners.
    let d = 'M' + points[0].join(' ')
    for (let i = 1; i < points.length - 1; i++) {
      const [p, c, n] = [points[i - 1], points[i], points[i + 1]]
      const toward = (q) => {
        const length = Math.hypot(q[0] - c[0], q[1] - c[1])
        const r = Math.min(7, length / 2)
        return length ? [c[0] + (q[0] - c[0]) / length * r, c[1] + (q[1] - c[1]) / length * r] : c
      }
      d += ' L' + toward(p).join(' ') + ' Q' + c.join(' ') + ' ' + toward(n).join(' ')
    }
    return d + ' L' + points.at(-1).join(' ')
  }

  /** A comet flies from sender to receiver, then the receiver ripples. */
  function fly(m, delay) {
    const from = isMe(m.from) ? 'me' : m.from, to = isMe(m.to) ? 'me' : m.to
    if (still.matches || from === to) return
    setTimeout(() => {
      if ($('swarm').hidden || !nodes.has(from) || !nodes.has(to)) return
      const track = svg('path', { d: curve(from, to), fill: 'none' }, $('comets'))
      const tail = [5, 4, 3, 2].map((r, i) => svg('circle', { r, class: 'comet', opacity: 1 - i * 0.25 }, $('comets')))
      const length = track.getTotalLength(), start = performance.now()
      const step = (now) => {
        const t = Math.min((now - start) / 900, 1)
        tail.forEach((dot, i) => {
          const u = Math.max(0, t - i * 0.05), eased = u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2
          const p = track.getPointAtLength(eased * length)
          dot.setAttribute('cx', p.x)
          dot.setAttribute('cy', p.y)
        })
        if (t < 1) return requestAnimationFrame(step)
        track.remove()
        tail.forEach((dot) => dot.remove())
        const b = nodes.get(to)
        if (!b) return
        const ripple = svg('circle', { cx: b.x, cy: b.y, r: 18, class: 'ripple' }, $('comets'))
        ripple.animate([{ r: '18px', opacity: 0.9 }, { r: '34px', opacity: 0 }], { duration: 600, easing: 'ease-out' }).onfinish = () => ripple.remove()
      }
      requestAnimationFrame(step)
    }, delay)
  }

  function drawSummary() {
    const count = (s) => agents.filter((a) => a.state === s).length
    const waiting = count('waiting'), working = count('working')
    $('crew').textContent = waiting ? working + ' 个在干活，' + waiting + ' 个在等你' : working ? working + ' 个在干活' : agents.length ? '都停着' : ''
    $('crew').className = 'status' + (waiting ? ' warn' : working ? '' : ' quiet')
  }

  /** Keyed list: rows are created once, updated, and moved only when the order changes. */
  function sync(list, cache, items, make, update) {
    for (const [id, row] of cache) if (!items.some((x) => x.id === id)) { row.li.remove(); cache.delete(id) }
    items.forEach((x, i) => {
      const row = cache.get(x.id) ?? cache.set(x.id, make(x)).get(x.id)
      update?.(row, x)
      if (list.children[i] !== row.li) list.insertBefore(row.li, list.children[i] ?? null)
    })
  }

  const person = (name) => { const a = byName(name); return a ? [badge(a.kind), name] : [name] }

  /** The group chat: what was said and sent, oldest first, user on the right. */
  const lines = new Map()
  let stick = true
  function drawChat() {
    const names = new Set(group.map((a) => a.name)), unique = new Map()
    for (const m of feed) {
      if (m.type === 'queue' || m.from === 'Orca' || m.from === m.to) continue
      if (m.type === 'status' && (m.subject === '在等你' || m.subject === '做完一轮')) continue
      if (!(isMe(m.from) || names.has(m.from)) || !(m.to === 'all' || names.has(m.to))) continue
      // Every Orca orchestration message has a unique msg_ id; don't collapse multi-turn "Re: ..." replies with the same subject.
      const dedupKey = m.id.startsWith('msg_') ? m.id : [m.from, m.to, m.type, (m.body || m.subject).slice(0, 80)].join('|')
      unique.set(dedupKey, m)
    }
    const list = [...unique.values()].sort((a, b) => a.at - b.at).slice(-100)
    $('quiet').hidden = group.length > 0
    sync($('chat'), lines, list, bubble)
    if (stick) $('chat').scrollTop = $('chat').scrollHeight
  }
  const bubble = (m) => {
    const mine = isMe(m.from), li = el('li', mine ? 'me' : '')
    const face = el(mine ? 'span' : 'button', 'face'), say = el('div', 'say'), box = el('div', 'bubble')
    face.title = showName(m.from)
    if (mine) face.append(el('span', 'me-mark', '我'))
    else face.append(...person(m.from).slice(0, -1))
    face.onclick = () => byName(m.from) && show(m.from)
    // Three lines of plain text, "@name" running straight into it; a click shows it all.
    const text = m.body || m.subject
    const to = () => (m.to === 'all' ? [] : [el('span', 'at', '@' + showName(m.to)), ' '])
    const short = el('div', 'short'), full = el('div', 'full')
    short.append(...to(), text.replace(/\*\*|`|^#+ /gm, '').replace(/\s+/g, ' '))
    full.append(...to(), Markdown(text))
    box.append(short, full)
    box.onclick = () => box.classList.toggle('open')
    say.append(el('div', 'by', showName(m.from) + '  ' + clock(m.at)), box)
    li.append(face, say)
    if (seen && !seen.has(m.id)) once(li, 'enter')
    return { li }
  }
  // ---- the divider: drag it (or use the arrow keys) to share the height between graph and chat ----
  // The divider goes where you drag it, down as well as up. The graph keeps its size:
  // a smaller area scrolls, a larger one holds it in the middle.
  const area = () => $('top').firstElementChild
  const sizeArea = (h) => Object.assign(area().style, { height: h + 'px', maxHeight: 'none' })
  const setSplit = (height, save) => {
    const h = Math.round(Math.max(70, Math.min(height, Math.max(70, $('swarm').clientHeight - 200))))
    sizeArea(h)
    if (save) orca.plugin.request('ui', { split: h })
  }
  $('grip').onpointerdown = (e) => {
    const from = e.clientY, start = area().getBoundingClientRect().height
    $('grip').classList.add('held')
    $('grip').setPointerCapture(e.pointerId)
    const to = (ev) => start + ev.clientY - from
    $('grip').onpointermove = (ev) => setSplit(to(ev))
    $('grip').onpointerup = $('grip').onpointercancel = (ev) => {
      $('grip').onpointermove = $('grip').onpointerup = $('grip').onpointercancel = null
      $('grip').classList.remove('held')
      setSplit(to(ev), true)
    }
  }
  $('grip').onkeydown = (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    setSplit(area().getBoundingClientRect().height + (e.key === 'ArrowUp' ? -24 : 24), true)
  }
  $('chat').onscroll = () => { const c = $('chat'); if (c.clientHeight) stick = c.scrollHeight - c.scrollTop - c.clientHeight < 24 }
  new ResizeObserver(() => { if (stick) $('chat').scrollTop = $('chat').scrollHeight }).observe($('chat'))

  /** One entry on the messages tab and under an agent's detail. */
  const message = (m) => {
    const li = el('li'), head = el('div', 'head'), names = el('span', 'names')
    head.append(...person(m.from).slice(0, -1))
    names.textContent = m.from === m.to ? showName(m.from) : showName(m.from) + ' → ' + showName(m.to)
    head.append(names, el('span', 'kind k-' + m.type, TYPE[m.type] ?? '消息'), el('span', 'dim num', clock(m.at)))
    const text = m.body && m.body !== m.subject ? (m.subject && !m.body.startsWith(m.subject) ? '**' + m.subject + '**\n\n' : '') + m.body : m.subject
    const body = el('div', 'clip' + (text.length > 140 || text.split('\n').length > 3 ? ' long' : ''))
    body.append(Markdown(text))
    body.onclick = () => body.classList.toggle('open')
    li.append(head, body)
    if (seen && !seen.has(m.id)) once(li, 'enter')
    return { li }
  }

  function drawFeed() {
    const list = feed
    $('empty').hidden = list.length > 0
    sync($('feed'), items, list, message)
  }

  // ---- one agent: its own page, the conversation as it was seen ----
  let drawn = '', from = 'swarm'
  function show(name, backTo) {
    const target = byName(name) ?? all.find((a) => a.name === name)
    if (!target) return
    picked = target.name
    more = null
    from = backTo ?? ($('load').hidden ? ($('msgs').hidden ? 'swarm' : 'msgs') : 'load')
    drawDetail()
    scrollTo(0, 0)
    orca.plugin.request('detail', { id: target.id }).then((d) => { if (picked === target.name) { more = d; drawDetail() } }).catch(() => {})
  }

  function close() {
    if (!picked) return
    picked = null
    drawn = ''
    $('detail').hidden = true
  }

  const turn = (who, label, at, text) => {
    const box = el('div', 'turn ' + who), by = el('div', 'by')
    by.append(label, at ? el('span', 'num', clock(at)) : '')
    box.append(by, Markdown(text))
    return box
  }

  let renaming = false
  function startRename() {
    if (!picked || renaming) return
    const a = byName(picked) ?? all.find((x) => x.name === picked)
    if (!a) return
    const nameEl = $('who').querySelector('.name')
    if (!nameEl) return
    renaming = true
    const input = el('input', 'rename-input')
    input.value = a.name
    input.maxLength = 14
    input.setAttribute('aria-label', '修改节点名称')
    nameEl.replaceWith(input)
    input.focus()
    input.select()
    let done = false
    const finish = async (save) => {
      if (done) return
      done = true
      renaming = false
      const next = input.value.trim()
      if (!save || !next || next === a.name) { drawn = ''; drawDetail(); return }
      try {
        const res = await orca.plugin.request('rename', { id: a.id, oldName: a.name, name: next })
        if (res?.ok) {
          if (res.ui?.pos) saved = res.ui.pos
          if (Array.isArray(res.agents)) all = res.agents
          picked = res.name
          drawn = ''
          redraw()
          drawDetail()
          return
        }
      } catch {}
      drawn = ''
      drawDetail()
    }
    input.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); void finish(true) }
      else if (e.key === 'Escape') { e.preventDefault(); void finish(false) }
    }
    input.onblur = () => void finish(true)
  }

  function drawDetail() {
    if (!picked || renaming) return
    $('detail').hidden = false
    $('swarm').hidden = $('msgs').hidden = $('load').hidden = true
    const a = byName(picked) ?? all.find((x) => x.name === picked)
    const related = feed.filter((m) => m.from === picked || m.to === picked).slice(0, 10)
    const turns = more?.turns ?? []
    const key = JSON.stringify([picked, a?.state, more, related.map((m) => m.id)])
    if (key === drawn) return
    drawn = key
    const spin = el('span', 'spin')
    spin.setAttribute('aria-label', STATE[a?.state ?? 'idle'])
    const label = el('span', 'grow cut name', picked)
    label.title = '双击改名'
    label.ondblclick = () => startRename()
    $('who').replaceChildren(badge(a?.kind ?? ''), label, spin)
    $('who').dataset.state = a?.state ?? 'idle'
    $('rename-agent').hidden = !a
    $('rename-agent').onclick = () => startRename()
    $('remove-agent').hidden = !a
    $('remove-agent').onclick = () => picked && removeNode(picked)
    const boss = a && agents.find((p) => p.id === a.parent)
    $('facts').textContent = a ? [KIND[a.kind] ?? a.kind, a.place, boss && boss.name + ' 派的', ago(a.since), a.state === 'working' && more?.tool ? '在用 ' + more.tool : ''].filter(Boolean).join(' · ') : ''
    const parts = []
    if (a?.task) parts.push(turn('you', boss?.name ?? '任务', 0, a.task))
    for (const t of turns) parts.push(turn(t.role === 'you' ? 'you' : 'agent', t.role === 'you' ? '指令' : picked, t.at, t.text))
    if (!turns.length) parts.push(el('div', 'turn dim', more ? '还没看到它的对话' : ''))
    if (related.length) {
      const list = el('ul')
      list.id = 'related'
      list.append(...related.map((m) => message(m).li))
      parts.push(el('h2', '', '相关消息'), list)
    }
    $('talk').replaceChildren(...parts)
  }

  $('back').onclick = () => { const back = from; close(); $(back).hidden = false }

  return {
    close,
    openById(id, backTo) {
      const target = all.find((a) => a.id === id)
      if (target) show(target.name, backTo)
    },
    choose(p, pos, hide, split) { if (split) sizeArea(split); picks = Array.isArray(p) ? p : []; saved = pos ?? {}; hideDone = !!hide },
    update(nextAgents, nextFeed) {
      all = pendingRemove.size ? nextAgents.filter((a) => !pendingRemove.has(a.id)) : nextAgents
      scope()
      if (nextFeed) feed = nextFeed
      const fresh = nextFeed && seen ? feed.filter((m) => !seen.has(m.id) && Date.now() - m.at < 120000).slice(0, 6) : []
      drawSummary()
      drawStage()
      drawChat()
      if (nextFeed) drawFeed()
      if (nextFeed) { seen = new Set(feed.map((m) => m.id)) }
      if (picked) drawDetail()
      // Only messages that just arrived fly: nothing replays on opening.
      fresh.reverse().forEach((m, i) => fly(m, 650 + i * 300))
    }
  }
})()
