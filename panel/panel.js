// Draws only while visible: pauses background polling when hidden to save CPU.
const $ = (id) => document.getElementById(id)
const SVG = 'http://www.w3.org/2000/svg'
const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); Object.assign(n, props); n.append(...kids); return n }
const svg = (tag, attrs = {}) => { const n = document.createElementNS(SVG, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n }
const ask = (name, input) => orca.plugin.request(name, input ?? null)

let view = 'load'
let version = -1
let latest = null
let showSessions = false

/** One reading: title, big number, thin progress bar, 30-tick sparkline, concise detail. */
function meter(title) {
  const value = el('b'), unit = el('small'), number = el('span')
  const fill = el('i')
  const spark = svg('svg', { class: 'spark', viewBox: '0 0 60 12', preserveAspectRatio: 'none', 'aria-hidden': 'true' })
  const note = el('div', { className: 'note dim cut' })
  value.append(number, unit)
  const box = el('section', { className: 'meter' }, el('div', { className: 'dim' }, title), value, el('div', { className: 'bar' }, fill), spark, note)
  $('metrics').append(box)
  return ({ text, suffix, ratio, detail, level, history, top = 100 }) => {
    box.dataset.level = level
    number.textContent = text
    unit.textContent = suffix
    fill.style.width = Math.max(0, Math.min(ratio, 1)) * 100 + '%'
    note.textContent = detail
    note.title = detail
    const last = history.slice(-30)
    spark.style.visibility = history.length ? '' : 'hidden'
    if (history.length) {
      spark.replaceChildren(...Array.from({ length: 30 }, (_, i) => {
        const v = last[i - (30 - last.length)]
        const h = v == null ? 1 : Math.max(1, Math.min(v / top, 1) * 12)
        return svg('rect', { x: i * 2, width: 1.1, y: 12 - h, height: h })
      }))
    }
  }
}

const heat = meter('温度'), cpu = meter('CPU'), gpu = meter('显卡'), power = meter('功耗'), mem = meter('内存'), disk = meter('硬盘')

function drawPick(bar) {
  for (const b of document.querySelectorAll('[data-bar]')) b.setAttribute('aria-pressed', bar.includes(b.dataset.bar))
}
for (const b of document.querySelectorAll('[data-bar]')) b.onclick = async () => {
  const bar = new Set(latest?.ui?.bar ?? [])
  bar.has(b.dataset.bar) ? bar.delete(b.dataset.bar) : bar.add(b.dataset.bar)
  drawPick([...bar])
  const ui = await ask('ui', { bar: [...bar] })
  if (latest) latest.ui = ui
}

function drawFanButtons(mode) {
  for (const b of document.querySelectorAll('[data-fan]')) b.setAttribute('aria-pressed', b.dataset.fan === mode)
}
for (const b of document.querySelectorAll('[data-fan]')) b.onclick = async () => {
  const mode = b.dataset.fan
  $('fan-note').hidden = true
  try {
    const r = await ask('fan', { mode })
    drawFanButtons(r?.mode ?? mode)
    if (!r?.ok) {
      $('fan-msg').textContent = r?.msg || '需要 SMC 权限才能调风扇'
      $('open-stats').hidden = !r?.hasStats
      $('fan-note').hidden = false
    }
  } catch {
    $('fan-msg').textContent = '风扇控制调用失败'
    $('open-stats').hidden = true
    $('fan-note').hidden = false
  }
}
$('open-stats').onclick = () => { void ask('fan', { action: 'open-stats' }) }

const STATE_LABEL = { working: '工作中', waiting: '等你', done: '空闲' }
function drawSessions(sess) {
  if (!sess) return
  const parts = [
    el('span', {}, el('i', { className: 'dot work' }), '工作 ' + sess.working),
    ...(sess.waiting ? [el('span', {}, el('i', { className: 'dot wait' }), '等你 ' + sess.waiting)] : []),
    el('span', { className: 'dim' }, el('i', { className: 'dot idle' }), '空闲 ' + sess.idle),
    el('span', { className: 'dim' }, '未关闭 ' + sess.open)
  ]
  $('sess-stats').replaceChildren(...parts)
  $('sess-toggle').hidden = !sess.open
  $('sess-toggle').textContent = showSessions ? '收起' : '展开'
  $('session-list').hidden = !showSessions || !sess.open
  if (showSessions && sess.open) {
    $('session-list').replaceChildren(...sess.list.map((s) => {
      const li = el('li', {},
        programIcon({ mark: s.kind, icon: '' }),
        el('span', { className: 'grow cut', title: s.name + ' · ' + s.place }, s.name),
        el('span', { className: 'dim cut', style: 'max-width:72px;font-size:11px' }, s.place !== s.name ? s.place : ''),
        el('span', { className: 'tag ' + s.state }, STATE_LABEL[s.state] ?? '空闲')
      )
      li.onclick = () => { Swarm.openById?.(s.id, 'load') }
      return li
    }))
  }
}
$('sess-toggle').onclick = () => { showSessions = !showSessions; drawSessions(latest?.sessions) }

function drawLoad(s) {
  latest = s
  drawPick(s.ui?.bar ?? [])
  const now = s.now ?? {}
  const off = s.sensor === 'none'
  const hot = (now.temp ?? 0) >= 85 || (now.cpu ?? 0) >= 85 || (now.mem ?? 0) >= 80
  const sess = s.sessions ?? { working: 0, waiting: 0, idle: 0, open: 0, list: [] }
  $('state').textContent = off
    ? `未检测到 macmon 传感器 · ${sess.working} 个工作中 / ${sess.open} 个未关闭`
    : hot
      ? `负载偏高 · ${sess.working} 个工作中 / ${sess.idle} 个空闲 / ${sess.open} 个未关闭`
      : `运行流畅 · ${sess.working} 个工作中 / ${sess.idle} 个空闲 / ${sess.open} 个未关闭`
  $('state').classList.toggle('warn', hot || off)

  const lvl = (v, warn, over) => (v == null ? 'ok' : v >= over ? 'over' : v >= warn ? 'near' : 'ok')
  const past = (col) => s.history.map((h) => h[col])
  const read = (k, suffix) => (now[k] == null || off ? { text: '–', suffix: '' } : { text: now[k], suffix })

  heat({
    ...read('temp', '°C'), ratio: (now.temp ?? 0) / 105,
    detail: now.fan != null ? '风扇 ' + now.fan + ' 转' : '无风扇',
    level: lvl(now.temp, 75, 88), history: past(2), top: 105
  })
  cpu({
    ...read('cpu', '%'), ratio: (now.cpu ?? 0) / 100,
    detail: s.cores + ' 核' + (now.cpuPower != null ? ' · ' + now.cpuPower + 'W' : ''),
    level: lvl(now.cpu, 72, 86), history: past(0)
  })
  gpu({
    ...read('gpu', '%'), ratio: (now.gpu ?? 0) / 100,
    detail: now.gpuPower != null ? 'GPU ' + now.gpuPower + 'W' : '核心占用',
    level: lvl(now.gpu, 75, 90), history: past(1)
  })
  const pwr = now.power
  const bat = now.battery != null ? (now.plugged ? '插电 ' : '电池 ') + now.battery + '%' : ''
  power({
    text: off || pwr == null ? '–' : pwr.toFixed(1), suffix: off || pwr == null ? '' : 'W',
    ratio: (pwr ?? 0) / 80,
    detail: [now.chipPower != null ? '芯片 ' + now.chipPower + 'W' : '', bat].filter(Boolean).join(' · ') || '整机功耗',
    level: lvl(pwr, 45, 65), history: past(4), top: 80
  })

  const usedMem = now.ramTotal ? now.ramUsed / now.ramTotal : (now.mem ?? 0) / 100
  const gb2 = (n) => (n / 2 ** 30).toFixed(1)
  mem({
    text: off ? '–' : Math.round(usedMem * 100), suffix: off ? '' : '%',
    ratio: usedMem,
    detail: now.ramTotal ? gb2(now.ramUsed) + ' / ' + Math.round(now.ramTotal / 2 ** 30) + ' GB' + (now.mem != null ? ' · 压 ' + now.mem + '%' : '') : '',
    level: lvl(now.mem, 68, 82), history: past(3)
  })

  const d = s.disk
  const totalG = d ? Math.round(d.total / 1e9) : 0
  const freeG = d ? Math.round(d.free / 1e9) : 0
  const usedG = Math.max(0, totalG - freeG)
  const full = d ? 1 - d.free / d.total : 0
  disk({
    text: d ? freeG : '–', suffix: d ? 'GB 剩' : '',
    ratio: full,
    detail: d ? `已用 ${usedG} / 共 ${totalG} GB` : '',
    level: full > 0.92 ? 'over' : full > 0.82 ? 'near' : 'ok', history: []
  })

  // Fan control card
  const fans = now.fans ?? []
  $('fan-box').hidden = off || !fans.length
  if (fans.length) {
    const rpmText = fans.map((f) => f.rpm).join(' / ') + ' 转'
    const pct = now.fanMax ? Math.min(100, Math.round(((now.fan ?? 0) / now.fanMax) * 100)) : 0
    $('fan-rpm').textContent = rpmText + (pct ? ` (${pct}%)` : '')
    drawFanButtons(s.fanControl?.mode ?? 'auto')
  }

  drawSessions(sess)
}

const GLYPHS = { term: 'M4 7l5 5-5 5M12 17h8', system: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1' }
function programIcon(p) {
  if (p.icon) return el('img', { className: 'badge', src: p.icon, alt: '' })
  const box = svg('svg', { class: 'badge', viewBox: '0 0 24 24', 'aria-hidden': 'true' })
  if (ICONS[p.mark]) for (const d of ICONS[p.mark].d) box.append(svg('path', { d, fill: ICONS[p.mark].c, 'fill-rule': 'evenodd' }))
  else box.append(svg('path', { d: GLYPHS[p.mark] ?? GLYPHS.term, fill: 'none', stroke: 'var(--orca-muted-foreground)', 'stroke-width': 2, 'stroke-linecap': 'round' }))
  return box
}

const programs = new Map()
function drawProcs(list) {
  const ids = new Set(list.map((p) => p.pid))
  for (const [pid, row] of programs) if (!ids.has(pid)) { row.li.remove(); programs.delete(pid) }
  list.forEach((p, i) => {
    let row = programs.get(p.pid)
    if (!row) {
      const mb = el('span', { className: 'dim num' }), cpuEl = el('span', { className: 'num pct' })
      const li = el('li', {}, programIcon(p), el('span', { className: 'grow cut', title: p.name + ' · ' + p.pid }, p.name), mb, cpuEl)
      row = { li, mb, cpu: cpuEl, icon: p.icon }
      programs.set(p.pid, row)
    } else if (row.icon !== p.icon) {
      row.li.firstChild.replaceWith(programIcon(p))
      row.icon = p.icon
    }
    row.mb.textContent = p.mb >= 1024 ? (p.mb / 1024).toFixed(1) + ' GB' : p.mb + ' MB'
    row.cpu.textContent = Math.round(p.cpu) + '%'
    if ($('procs').children[i] !== row.li) $('procs').insertBefore(row.li, $('procs').children[i] ?? null)
  })
}

let timer
let busy = false
let again = false
async function refresh() {
  if (document.hidden) return
  if (busy) { again = true; return }
  busy = true
  clearTimeout(timer)
  await new Promise((done) => { requestAnimationFrame(done); setTimeout(done, 1500) })
  try {
    const s = await ask('snapshot', { version, view })
    if (s.procs) drawProcs(s.procs)
    if (first) { first = false; restore(s.ui); document.body.classList.add('ready') }
    drawLoad(s)
    if (s.feed) version = s.version
    Swarm.update(s.agents, s.feed)
  } catch {
    document.body.classList.add('ready')
    $('state').textContent = '连接中断，正在重试'
    $('state').classList.add('warn')
  }
  busy = false
  if (!document.hidden) timer = setTimeout(refresh, again ? 0 : 2500)
  again = false
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(timer)
  else void refresh()
})

let first = true
const TABS = ['swarm', 'msgs', 'load']
function select(name) {
  view = name
  Swarm.close()
  for (const other of TABS) {
    $(other).hidden = other !== name
    $('tab-' + other).setAttribute('aria-selected', other === name)
  }
}
function restore(ui) {
  $('fold-top').setAttribute('aria-expanded', ui?.top !== false)
  Swarm.choose(ui?.places, ui?.pos, ui?.hideDone, ui?.split)
  if (ui?.tab && ui.tab !== 'load') { select(ui.tab); setTimeout(refresh, 0) }
}
for (const name of TABS) $('tab-' + name).onclick = () => { select(name); ask('ui', { tab: name }); refresh() }
$('fold-top').onclick = () => {
  const open = $('fold-top').getAttribute('aria-expanded') !== 'true'
  $('fold-top').setAttribute('aria-expanded', open)
  ask('ui', { top: open })
}
refresh()
