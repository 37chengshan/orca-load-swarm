import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statfsSync, statSync, writeFileSync } from 'node:fs'
import { cpus, homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { isSystemPrompt, parseMacmon, parseOrcaMail, parseProcs, type Metrics } from './core.ts'

// Runtime files live outside the plugin folder: writing inside it would reload the plugin.
const DIR = process.env.LOAD_SWARM_DIR || join(homedir(), '.orca-load-swarm')
const EVENTS = join(DIR, 'events.jsonl')
const SAMPLE_MS = 3000

type Agent = { id: string; name: string; kind: string; state: 'working' | 'waiting' | 'done'; since: number; task: string; place: string; parent?: string; doing: string; hive?: boolean; peer?: boolean; peerWith?: string[]; result?: string }
type HostAgent = { terminalId: string | null; title: string | null; agent: string | null; state: string; stateStartedAt: number; sessionId?: string | null; task?: { title: string } | null }
type Extra = { address?: string; paneKey?: string; parentPane?: string | null; tool: string; prompt: string; reply: string }
type Meta = { id: string; name: string; task: string; seq: number; who?: string; customName?: string; kind?: string; place?: string; parent?: string; since?: number; hive?: boolean; doing?: string; result?: string }
type Seen = { id: string; since: number; kind: string; state: string }
type Turn = { role: 'you' | 'agent'; text: string; at: number }
type Msg = { id: string; at: number; from: string; to: string; type: string; subject: string; body: string }
type LiveSession = { id: string; name: string; kind: string; place: string; state: Agent['state']; since: number }

const run = (cmd: string, args: string[], timeout = 8000) =>
  new Promise<string>((ok) => execFile(cmd, args, { timeout, maxBuffer: 8 << 20 }, (e, out) => ok(e ? '' : String(out))))
const runCheck = (cmd: string, args: string[], timeout = 6000) =>
  new Promise<{ ok: boolean; out: string; err: string }>((resolve) =>
    execFile(cmd, args, { timeout, maxBuffer: 1 << 20 }, (e, out, err) => resolve({ ok: !e, out: String(out ?? ''), err: String(err ?? (e?.message ?? '')) })))
const which = (name: string, extra: string[]) => extra.find((p) => existsSync(p)) ?? name
const clip = (s: unknown, n: number) => String(s ?? '').slice(0, n)
const mtime = (p: string) => { try { return statSync(p).mtimeMs } catch { return 0 } }

let stop: (() => void) | undefined

export default function activate(orca: OrcaWorkerApi) {
  mkdirSync(DIR, { recursive: true, mode: 0o700 })

  const macmon = which('macmon', ['/opt/homebrew/bin/macmon', '/usr/local/bin/macmon'])
  const cli = which('orca', ['/Applications/Orca.app/Contents/Resources/bin/orca'])
  const sqlite = which('sqlite3', ['/usr/bin/sqlite3'])
  const smcBin = ['/opt/homebrew/bin/smc', '/usr/local/bin/smc', '/usr/bin/smc'].find((p) => existsSync(p)) ?? ''
  const statsApp = existsSync('/Applications/Stats.app') ? '/Applications/Stats.app' : ''

  const history: Metrics[] = []
  let child: ChildProcess | undefined
  let barText = ''
  let stopped = false
  let restart: ReturnType<typeof setTimeout> | undefined
  let fanMode: 'auto' | 'mid' | 'max' = 'auto'

  // ---- bus: append-only JSON lines ----
  const emit = (from: string, to: string, type: string, subject: string, body = '', id?: string, at?: number) => {
    try {
      if (existsSync(EVENTS) && statSync(EVENTS).size > 1 << 20) renameSync(EVENTS, EVENTS + '.1')
      const m: Msg = { id: id ?? 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: at ?? Date.now(), from, to, type, subject: clip(subject, 120), body: clip(body, 800) }
      appendFileSync(EVENTS, JSON.stringify(m) + '\n', { mode: 0o600 })
    } catch (e) { orca.log('event write failed: ' + e) }
  }

  // ---- what the panel and the status bar remember ----
  const UI = join(DIR, 'ui.json')
  type BarKey = 'cpu' | 'gpu' | 'mem' | 'disk' | 'power' | 'temp' | 'active'
  const BAR: Record<BarKey, string> = { cpu: 'CPU', gpu: '显卡', mem: '内存', disk: '硬盘', power: '功耗', temp: '温度', active: '活跃' }
  let ui = { tab: 'load', top: true, places: [] as string[], hideDone: false, split: 0, pos: {} as Record<string, unknown>, removed: [] as string[], bar: ['cpu', 'gpu', 'mem', 'disk'] as BarKey[] }
  try { ui = { ...ui, ...JSON.parse(readFileSync(UI, 'utf8')) } } catch {}
  if (!Array.isArray(ui.removed)) ui.removed = []
  const saveUi = () => writeFileSync(UI, JSON.stringify(ui), { mode: 0o600 })

  let disk: { total: number; free: number } | null = null
  let diskAt = 0
  const readDisk = () => {
    if (Date.now() - diskAt < 30000) return
    diskAt = Date.now()
    try { const d = statfsSync('/System/Volumes/Data'); disk = { total: d.blocks * d.bsize, free: d.bavail * d.bsize } } catch {}
  }

  let liveSessions: LiveSession[] = []

  /** The line at the bottom of Orca: the chosen readings, updated only when text changes. */
  function drawBar() {
    const m = history.at(-1)
    if (!m) return
    readDisk()
    const workingCount = liveSessions.filter((s) => s.state === 'working').length
    const vals: Record<BarKey, string | null> = {
      cpu: m.cpu != null ? `CPU ${m.cpu}%` : null,
      gpu: m.gpu != null ? `显卡 ${m.gpu}%` : null,
      mem: m.ramTotal ? `内存 ${Math.round((m.ramUsed! / m.ramTotal) * 100)}%` : m.mem != null ? `内存 ${m.mem}%` : null,
      disk: disk ? `余 ${Math.round(disk.free / 1e9)}G` : null,
      power: m.power != null ? `${Math.round(m.power)}W` : null,
      temp: m.temp != null ? `${m.temp}°` : null,
      active: workingCount ? `活跃 ${workingCount}` : null
    }
    const text = ui.bar.map((k) => vals[k]).filter(Boolean).join(' · ') || '负载'
    if (text === barText) return
    barText = text
    void orca.host.call('statusBar.update', { id: 'load', text: clip(text, 64), tone: 'neutral' }).catch(() => {})
  }

  // ---- sensor sampling (macmon at 3s interval for minimal CPU) ----
  const onSample = (m: Metrics) => {
    history.push(m)
    if (history.length > 60) history.shift()
    drawBar()
  }

  const startSensor = () => {
    if (!existsSync(macmon) && macmon === 'macmon') return
    let buf = ''
    child = spawn(macmon, ['pipe', '-i', String(SAMPLE_MS)], { stdio: ['ignore', 'pipe', 'ignore'] })
    child.stdout!.on('data', (d) => {
      buf += d
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const m = parseMacmon(buf.slice(0, i))
        buf = buf.slice(i + 1)
        if (m) onSample(m)
      }
    })
    child.on('error', () => orca.log('macmon not found: sensor metrics disabled'))
    child.on('close', () => { if (!stopped) restart = setTimeout(startSensor, 15000) })
  }
  startSensor()

  // ---- hooks & events ----
  orca.hooks.on('agent.prompt.before', (event) => {
    emit('Orca', event.terminalId, 'prompt', '派活', event.prompt)
  })
  orca.hooks.on('agent.tool.after', (event) => {
    if (!['SendMessage', 'Agent', 'Task'].includes(event.tool)) return
    const i = (event.input ?? {}) as Record<string, unknown>
    emit(event.terminalId ?? event.agent, clip(i.to ?? i.subagent_type ?? '子代理', 60), 'tool', clip(i.summary ?? i.description ?? event.tool, 120), clip(i.message ?? i.prompt, 400))
  })
  orca.events.on('agent.status.changed', (p) => {
    void scan()
      .then(() => (p.state === 'working' ? enrich(1000, agents, true) : Date.now() - viewedAt < 6000 ? enrich(4000) : undefined))
      .then(() => { announce(); return refreshFeed() })
    if (p.state === 'blocked' || p.state === 'waiting') emit(p.paneKey, p.paneKey, 'status', '在等你')
  })

  // ---- cached file readers (mtime-gated to eliminate repeated sync disk I/O) ----
  const TITLES = join(DIR, 'titles.json')
  let titlesStamp = -1
  let titlesMap: Record<string, string> = {}
  const getTitles = () => {
    const st = mtime(TITLES)
    if (st !== titlesStamp) {
      titlesStamp = st
      try { titlesMap = JSON.parse(readFileSync(TITLES, 'utf8')) } catch { titlesMap = {} }
    }
    return titlesMap
  }
  const cardCache = new Map<string, { at: number; data: Record<string, any> }>()
  const readCard = (project: string, who: string): Record<string, any> => {
    const p = join(project, '.hive/cards', who + '.json')
    const st = mtime(p)
    if (!st) return {}
    const hit = cardCache.get(p)
    if (hit && hit.at === st) return hit.data
    let data: Record<string, any> = {}
    try { data = JSON.parse(readFileSync(p, 'utf8')) } catch {}
    cardCache.set(p, { at: st, data })
    return data
  }
  const titleOf = (who: string, project?: string): string => {
    const t = getTitles()[who]
    if (t) return clip(t, 14)
    if (project) {
      const ct = readCard(project, who).title
      if (ct) return clip(ct, 14)
    }
    return who
  }
  const projects = new Set<string>()
  const finished = (who: string | undefined, at?: string, since = 0) => !!who && [at, ...projects].some((p) => {
    if (!p) return false
    const cardAt = mtime(join(p, '.hive/cards', who + '.json'))
    if (!cardAt || (since && cardAt < since - 2000)) return false
    return readCard(p, who).state === '完工'
  })

  // ---- agent roster & conversation memory ----
  let agents: Agent[] = []
  let scanAt = 0
  let scanning = false
  let viewedAt = 0
  const extras = new Map<string, Extra>()
  const talk = new Map<string, Turn[]>()
  const remember = (id: string, x: Extra, state: string) => {
    const turns = talk.get(id) ?? talk.set(id, []).get(id)!
    const add = (role: Turn['role'], text: string) => {
      if (!text) return
      const last = [...turns].reverse().find((t) => t.role === role)
      if (last?.text === text) return
      if (role === 'agent' && turns.at(-1)?.role === 'agent') turns.pop()
      turns.push({ role, text, at: Date.now() })
      if (turns.length > 12) turns.shift()
    }
    add('you', x.prompt)
    if (state !== 'working' || x.reply) add('agent', x.reply)
  }

  const places = new Map<string, string>()
  const runCoord = new Map<string, string>()
  const botHomes = new Map<string, { id: string; name: string; kind: string; state: Agent['state']; since: number; place: string; prompt: string; reply: string; paneKey?: string }>()
  let peerPairs: [string, string][] = []
  const seenState = new Map<string, string>()
  const written = new Set<string>()
  try { for (const l of readFileSync(EVENTS, 'utf8').split('\n')) { const id = l.match(/"id":"([dfu]-[^"]+)"/)?.[1]; if (id) written.add(id) } } catch {}
  const one = (s: unknown, n = 120) => clip(String(s ?? '').replace(/\s+/g, ' ').trim(), n)
  const short = (task: string) => task.match(/([^/\s，。]+)\.md/)?.[1] ?? clip(task, 8)

  const NAMES_FILE = join(DIR, 'agents.json')
  const known = new Map<string, Meta>()
  try { for (const [k, v] of JSON.parse(readFileSync(NAMES_FILE, 'utf8')) as [string, Meta][]) known.set(k, v) } catch {}
  const saveAgents = () => writeFileSync(NAMES_FILE, JSON.stringify([...known].slice(-400)), { mode: 0o600 })
  const lastSeen = new Map<string, { agent: Agent; at: number }>()
  let dirty = false
  let uiDirty = false
  const migrateName = (oldName: string, newName: string) => {
    if (!oldName || !newName || oldName === newName) return
    for (const map of Object.values(ui.pos)) {
      if (map && typeof map === 'object' && oldName in (map as Record<string, unknown>)) {
        const rec = map as Record<string, unknown>
        if (!(newName in rec)) rec[newName] = rec[oldName]
        delete rec[oldName]
        uiDirty = true
      }
    }
    for (const [k, v] of places) if (v === oldName) places.set(k, newName)
    namesVersion++
  }
  let seq = Math.max(0, ...[...known.values()].map((m) => m.seq))
  const isRoleName = (name: string) => /(师|总监|监督|员|手|工|官|长|家|匠|engineer|designer|director|architect|lead|artist|writer)$/i.test(name.replace(/\s+\d+$/, ''))
  const isPlaceholderId = (id: string) => id.startsWith('folder:') || id.startsWith('identity:') || id.includes('::/')

  const GEMTASK = process.env.LOAD_SWARM_GEMTASK || join(homedir(), '.local/state/gemtask')
  const records = new Map<string, { at: number; task: any }>()
  function webTasks() {
    const out: { id: string; folder: string; owner: string; prompt: string; started: number; done: number }[] = []
    let files: string[] = []
    try { files = readdirSync(GEMTASK).filter((f) => f.endsWith('.json') && !/^(web-req|ui-cache)|\.finalize\./.test(f)) } catch { return out }
    for (const f of files) {
      const at = mtime(join(GEMTASK, f))
      if (Date.now() - at > 7 * 86400000) continue
      let r = records.get(f)
      if (!r || r.at !== at) {
        try { r = { at, task: JSON.parse(readFileSync(join(GEMTASK, f), 'utf8')) } } catch { continue }
        records.set(f, r)
      }
      const t = r.task
      if (!t?.id || !t.folder) continue
      const started = Number(t.started) * 1000
      const done = mtime(join(t.folder, '.gemini-tasks', t.id + '.md'))
      const prompt = String(t.prompt_head ?? '')
      const finishedAt = done > started ? done : 0
      if (!finishedAt && Date.now() - started > 10800000) continue
      if (finishedAt && Date.now() - finishedAt > 1800000 && !/你叫「/.test(prompt)) continue
      out.push({ id: t.id, folder: t.folder, owner: t.owner ?? '', prompt, started, done: finishedAt })
    }
    for (const t of out) t.owner ||= out.find((o) => o.folder === t.folder && o.owner)?.owner ?? ''
    return out.sort((a, b) => a.started - b.started)
  }

  async function scan() {
    if (scanning) return
    scanning = true
    scanAt = Date.now()
    try {
      const hidden = new Set(ui.removed)
      const { workspaces } = await orca.host.call('workspace.list', { includeStatus: true }) as { workspaces: { id: string; name: string; path?: string; status?: { state: string } }[] }
      const rows: { w: { id: string; name: string; path?: string }; a: HostAgent; id: string }[] = []
      for (const w of workspaces.filter((w) => w.status && w.status.state !== 'inactive')) {
        try {
          for (const a of (await orca.host.call('agents.list', { workspaceId: w.id }) as { agents: HostAgent[] }).agents) {
            const id = a.sessionId ?? a.terminalId ?? w.id + a.stateStartedAt
            if (hidden.has(id)) continue
            rows.push({ w, a, id })
          }
        } catch {}
      }
      if (rows.some((r) => !known.has(r.id) || (r.a.state === 'working' && known.get(r.id)?.since !== r.a.stateStartedAt))) {
        await enrich(2000, rows.map((r) => ({ id: r.id, since: r.a.stateStartedAt, kind: r.a.agent ?? '', state: r.a.state })))
      }
      rows.sort((x, y) => Number(!!x.a.task) - Number(!!y.a.task) || Number(!!x.a.terminalId) - Number(!!y.a.terminalId))
      const used = new Set([...known.values()].filter((m) => rows.some((r) => r.id === m.id)).map((m) => m.name))
      for (const { w, a, id } of rows) {
        const x = extras.get(id)
        const task = one(a.task?.title ?? (x?.parentPane ? x.prompt : ''), 200)
        const old = known.get(id)
        if (old) {
          if (task && (!old.task || (a.task?.title && old.task !== task))) { old.task = task; dirty = true }
          continue
        }
        const hive = (task + ' ' + (x?.prompt ?? '')).match(/你叫「([^」]{1,14})」/)?.[1]
        const base = clip(hive ?? (task ? short(task) : used.has(w.name) && a.title ? a.title : w.name), 14)
        let name = base
        for (let i = 2; used.has(name); i++) name = base + ' ' + i
        used.add(name)
        known.set(id, { id, name, task, seq: ++seq })
        dirty = true
      }

      const now = Date.now()
      const currentOpen: LiveSession[] = []
      for (const { w, a, id } of rows) {
        const meta = known.get(id)!
        const x = extras.get(id)
        let state: Agent['state'] = a.state === 'working' ? 'working' : a.state === 'done' ? 'done' : 'waiting'
        if (a.terminalId) places.set(a.terminalId, meta.name)
        if (x?.address) places.set(x.address, meta.name)
        const doing = x ? (state === 'working' && x.tool ? '正在用 ' + x.tool : one(state === 'working' ? x.prompt : x.reply)) : meta.task
        const latestWho = (x?.prompt ?? '').match(/你叫「([^」]{1,14})」/)?.[1]
        const taskWho = meta.task.match(/你叫「([^」]{1,14})」/)?.[1]
        const who = latestWho ?? taskWho ?? meta.who
        if (who) {
          const title = meta.customName || titleOf(who, w.path)
          if (meta.who !== who || meta.name !== title) {
            const prevName = meta.name
            meta.who = who
            meta.name = title
            if (prevName && prevName !== title) migrateName(prevName, title)
            dirty = true
          }
          places.set(who, meta.name)
        } else if (meta.customName && meta.name !== meta.customName) {
          const prevName = meta.name
          meta.name = meta.customName
          migrateName(prevName, meta.name)
          dirty = true
        }
        const identity = !!who
        if (state !== 'working' && finished(who, w.path, a.stateStartedAt)) state = 'done'
        const agent: Agent = { hive: identity, result: x?.reply ?? '', id, name: meta.name, kind: a.agent ?? '', state, since: a.stateStartedAt, task: meta.task, place: w.name, doing }
        if (meta.kind !== agent.kind || meta.place !== agent.place || meta.hive !== identity || meta.since !== agent.since || meta.doing !== doing) {
          meta.kind = agent.kind; meta.place = agent.place; meta.hive = identity; meta.since = agent.since; meta.doing = doing; dirty = true
        }
        if (agent.result && meta.result !== agent.result.slice(0, 300)) { meta.result = agent.result.slice(0, 300); dirty = true }
        lastSeen.set(id, { at: now, agent })
        currentOpen.push({ id, name: meta.name, kind: agent.kind, place: agent.place, state, since: agent.since })
      }
      liveSessions = currentOpen

      const bots = new Map(workspaces.map((w) => [w.path ?? '', w.name]))
      for (const t of webTasks()) {
        projects.add(t.folder)
        const place = bots.get(t.owner) ?? basename(t.folder)
        const who = t.prompt.match(/你叫「([^」]{1,14})」/)?.[1] ?? clip(t.id.replace(/^[a-z]+-/, ''), 14)
        const id = 'gem:' + t.id
        if (hidden.has(id)) continue
        const hive = /你叫「/.test(t.prompt)
        let meta = known.get(id)
        if (!meta) {
          let name = who
          for (let i = 2; [...known.values()].some((m) => m.name === name && lastSeen.has(m.id)); i++) name = who + ' ' + i
          meta = { id, name, task: one(t.prompt.split('\n').find((l) => l.replace(/【.*?】/, '').trim() && !l.startsWith('【') && !l.startsWith('你叫')) ?? t.id, 200).replace(/^#+\s*/, ''), seq: ++seq }
          known.set(id, meta)
          dirty = true
        }
        const card = readCard(t.folder, who)
        const title = meta.customName || (hive ? titleOf(who, t.folder) : meta.name)
        if (title !== meta.name) {
          const prevName = meta.name
          meta.name = title
          migrateName(prevName, title)
          dirty = true
        }
        if (hive) places.set(who, title)
        let result = meta.result ?? ''
        if (t.done && (!result || meta.since !== t.done)) {
          try { result = one(readFileSync(join(t.folder, '.gemini-tasks', t.id + '.md'), 'utf8').replace(/^#.*$/gm, ''), 300) } catch {}
        }
        const doing = one(card.doing || card.task || meta.task)
        const since = t.done || t.started
        const agent: Agent = { hive, result, id, name: meta.name, kind: 'gemini', state: t.done || (hive && finished(who, t.folder, t.started)) ? 'done' : 'working', since, task: meta.task, place, doing }
        if (meta.kind !== 'gemini' || meta.place !== place || meta.hive !== hive || meta.since !== since || meta.doing !== doing || (result && meta.result !== result)) {
          meta.kind = 'gemini'; meta.place = place; meta.hive = hive; meta.since = since; meta.doing = doing; if (result) meta.result = result; if (hive && !meta.who) meta.who = who; dirty = true
        }
        lastSeen.set(id, { at: now, agent })
      }
      for (const [id, s] of lastSeen) if (now - s.at > 12000) lastSeen.delete(id)
      const live = [...lastSeen.values()].map((s) => s.agent)
      const liveNames = new Set(live.map((a) => a.name))

      const histByName = new Map<string, Meta>()
      for (const [id, meta] of known) {
        if (hidden.has(id) || lastSeen.has(id) || liveNames.has(meta.name)) continue
        const isHiveMember = !!(meta.hive || meta.who || (id.startsWith('gem:') && isRoleName(meta.name)))
        if (!isHiveMember) continue
        const prev = histByName.get(meta.name)
        if (!prev || (isPlaceholderId(prev.id) && !isPlaceholderId(id)) || (isPlaceholderId(prev.id) === isPlaceholderId(id) && meta.seq > prev.seq)) {
          histByName.set(meta.name, meta)
        }
      }
      const historical: Agent[] = [...histByName.values()].map((meta) => ({
        id: meta.id, name: meta.name, kind: meta.kind ?? (meta.id.startsWith('gem:') ? 'gemini' : 'omp'),
        state: 'done', since: meta.since ?? 0, task: meta.task,
        place: meta.place ?? (meta.id.startsWith('gem:') ? 'Web' : 'Workspace'),
        parent: meta.parent, doing: meta.doing || meta.task, hive: true, result: meta.result ?? ''
      }))

      const found = [...live, ...historical]
      const seqOf = (id: string) => known.get(id)?.seq ?? Number.MAX_SAFE_INTEGER
      const directors = found.filter((p) => !p.hive && !p.task).sort((a, b) => seqOf(a.id) - seqOf(b.id))
      for (const a of found) {
        const pane = extras.get(a.id)?.parentPane
        const boss = (pane && found.find((p) => extras.get(p.id)?.paneKey === pane))
          || (a.parent && found.find((p) => p.id === a.parent))
          || (a.task ? directors.find((p) => p.place === a.place) : undefined)
        if (boss && a.hive) places.set('总监', boss.name)
        a.parent = boss?.id === a.id ? undefined : boss?.id
      }
      const leads = [...new Set(found.filter((a) => a.hive && a.parent).map((a) => a.parent!))].sort((a, b) => seqOf(a) - seqOf(b))
      const primaryLead = leads[0] ?? directors.find((p) => p.name === places.get('总监'))?.id ?? directors[0]?.id
      if (primaryLead) {
        for (const a of found) if (a.hive && !a.parent && a.id !== primaryLead) a.parent = primaryLead
      }

      // Include peer bots that directly collaborate with a hive lead via Orca mail.
      const leadNames = new Set(found.filter((a) => a.hive && a.parent).map((a) => found.find((p) => p.id === a.parent)?.name).filter((n): n is string => !!n))
      const activeByAddr = new Map<string, Agent>()
      for (const a of found) { const addr = extras.get(a.id)?.address; if (addr) activeByAddr.set(addr, a) }
      const peerEdges = new Map<string, Set<string>>()
      const addPeer = (x: string, y: string) => {
        if (x === y) return
        ;(peerEdges.get(x) ?? peerEdges.set(x, new Set()).get(x)!).add(y)
        ;(peerEdges.get(y) ?? peerEdges.set(y, new Set()).get(y)!).add(x)
      }
      for (const [hA, hB] of peerPairs) {
        const nameA = activeByAddr.get(hA)?.name ?? botHomes.get(hA)?.name ?? places.get(hA)
        const nameB = activeByAddr.get(hB)?.name ?? botHomes.get(hB)?.name ?? places.get(hB)
        if (!nameA || !nameB || nameA === nameB) continue
        if (!leadNames.has(nameA) && !leadNames.has(nameB)) continue
        for (const [handle, otherName] of [[hA, nameB], [hB, nameA]] as const) {
          const home = botHomes.get(handle)
          if (!home || hidden.has(home.id)) continue
          addPeer(home.name, otherName)
          const existing = found.find((a) => a.name === home.name)
          if (existing) existing.peer = true
          else {
            if (!known.has(home.id)) {
              known.set(home.id, { id: home.id, name: home.name, task: '', seq: ++seq, kind: home.kind, place: home.place, since: home.since })
              dirty = true
            }
            extras.set(home.id, { address: handle, paneKey: home.paneKey, parentPane: null, tool: '', prompt: home.prompt, reply: home.reply })
            found.push({
              id: home.id, name: home.name, kind: home.kind, state: home.state, since: home.since,
              task: '', place: home.place, doing: one(home.reply || home.prompt), hive: false, peer: true, result: home.reply
            })
          }
        }
      }
      for (const a of found) {
        const peers = peerEdges.get(a.name)
        if (peers?.size) { a.peer = true; a.peerWith = [...peers] }
      }
      for (const a of live) {
        const meta = known.get(a.id)
        if (meta && a.parent && meta.parent !== a.parent) { meta.parent = a.parent; dirty = true }
      }
      if (dirty) { dirty = false; saveAgents() }
      if (uiDirty) { uiDirty = false; saveUi() }

      const at = (id: string) => known.get(id)!.seq
      const key = (a: Agent) => (a.parent ? at(a.parent) + at(a.id) / 1e6 : at(a.id))
      agents = found.sort((a, b) => key(a) - key(b)).slice(0, 120)
      drawBar()
      announce()
      if (Date.now() - viewedAt < 6000) void enrich(5000).then(() => { announce(); return refreshFeed() })
    } catch (e) { orca.log('scan: ' + e) } finally { scanning = false }
  }

  function announce() {
    for (const a of agents) {
      const boss = agents.find((p) => p.id === a.parent)
      const before = seenState.get(a.id)
      seenState.set(a.id, a.state)
      const said = extras.get(a.id)
      if (said?.prompt && !isSystemPrompt(said.prompt) && (!a.task || (one(said.prompt, 200) !== a.task && !said.prompt.includes('=== TASK ===')))) {
        let h = 0
        for (const ch of said.prompt) h = (h * 31 + ch.charCodeAt(0)) | 0
        const id = 'u-' + a.id + '-' + h
        if (!written.has(id)) { written.add(id); emit('me', a.name, 'user', said.prompt, said.prompt, id, a.since) }
      }
      if (!boss) continue
      const note = (id: string, from: string, to: string, type: string, at: number, text: string) => {
        if (written.has(id)) return
        written.add(id)
        emit(from, to, type, text, text, id, at)
      }
      const rawBrief = said?.prompt || a.task
      if (!/^\s*(Continue work from the prior Orca session|This session is being continued)/.test(rawBrief)) {
        const brief = rawBrief.replace(/^[\s\S]*?=== TASK ===/, '').replace(/【蜂群协作】.*?同时干同一个项目。/, '').trim() || '开工'
        note('d-' + a.id, boss.name, a.name, 'prompt', a.since, brief)
      }
      if (a.state === 'done' && before && before !== 'done') note('f-' + a.id + '-' + a.since, a.name, boss.name, 'worker_done', Date.now(), a.result || '做完了')
    }
  }

  let psAt = 0
  let workersAt = 0
  let enriching: Promise<void> | null = null
  let reEnrich = false
  /** Single-pass worktree ps enrichment (no duplicate CLI spawns). */
  function enrich(maxAge: number, list: Seen[] = agents, urgent = false): Promise<void> {
    if (enriching) { if (urgent) reEnrich = true; return enriching }
    if (Date.now() - psAt < maxAge) return Promise.resolve()
    psAt = Date.now()
    enriching = (async () => {
      try {
        const wts = JSON.parse(await run(cli, ['worktree', 'ps', '--limit', '200', '--json'])).result.worktrees as any[]
        const rows: any[] = []
        const byId = new Map<string, string>()
        for (const w of wts) {
          byId.set(w.worktreeId, w.bot || w.displayName || w.repo)
          for (const a of w.agents ?? []) {
            rows.push(a)
            for (const k of [a.address, a.paneKey]) if (k && !places.has(k)) places.set(k, clip(w.bot || w.displayName || w.repo, 14))
            if (w.bot && String(w.worktreeId ?? '').startsWith('folder:') && !a.parentPaneKey && a.address?.startsWith('orca_session_id:')) {
              const name = clip(w.bot, 14)
              const st: Agent['state'] = a.state === 'working' ? 'working' : a.state === 'done' ? 'done' : 'waiting'
              const prev = botHomes.get(a.address)
              if (!prev || prev.id === a.address) {
                botHomes.set(a.address, {
                  id: a.address, name, kind: a.agentType ?? '', state: st, since: a.stateStartedAt ?? 0,
                  place: name, prompt: clip(a.prompt, 2000), reply: clip(a.lastAssistantMessage, 6000), paneKey: a.paneKey
                })
              }
            }
          }
        }
        for (const a of list) {
          const hit = rows.filter((r) => r.orcaSessionId === a.id || r.address === a.id || r.address === 'orca_session_id:' + a.id)
          const matched = hit.length === 1 ? hit : rows.filter((r) => r.stateStartedAt === a.since && r.agentType === a.kind)
          if (matched.length !== 1) continue
          const r = matched[0]
          extras.set(a.id, { address: r.address, paneKey: r.paneKey, parentPane: r.parentPaneKey, tool: r.toolName ?? '', prompt: clip(r.prompt, 2000), reply: clip(r.lastAssistantMessage, 6000) })
          remember(a.id, extras.get(a.id)!, a.state)
        }
        if (Date.now() - workersAt > 180000) {
          workersAt = Date.now()
          for (const w of JSON.parse(await run(cli, ['orchestration', 'worker-list', '--json'])).result.workers) {
            const name = clip((byId.get(w.workspace) ?? '子任务') + '·' + String(w.dispatchId).slice(-4), 24)
            for (const k of [w.terminal, 'dispatch:' + w.dispatchId]) if (k && !places.has(k)) places.set(k, name)
          }
        }
        namesVersion++
      } catch {}
    })().finally(() => {
      enriching = null
      if (reEnrich) {
        reEnrich = false
        void enrich(0).then(() => { announce(); return refreshFeed() })
      }
    })
    return enriching
  }

  // ---- messages: read-only sqlite3 against orchestration.db (~20 ms) + events.jsonl ----
  let raw: Msg[] = []
  let rawVersion = 0
  let namesVersion = 0
  let feed: Msg[] = []
  let feedKey = ''
  let mail: Msg[] = []
  let mailAt = 0
  let mailStamp = ''
  let linesStamp = 0
  let reading = false
  const ORCH_DB = process.env.LOAD_SWARM_ORCH_DB || join(homedir(), 'Library/Application Support/orca/orchestration.db')

  async function loadOrchNames() {
    if (!existsSync(ORCH_DB)) return
    const sql = 'SELECT d.id AS dispatch_id, d.assignee_handle, d.assignee_orca_session_id, d.run_id, t.task_title, r.coordinator_orca_session_id FROM dispatch_contexts d LEFT JOIN tasks t ON t.id = d.task_id LEFT JOIN runs r ON r.id = d.run_id ORDER BY d.rowid DESC LIMIT 200;'
    const peerSql = "SELECT DISTINCT from_handle, to_handle FROM messages WHERE from_handle LIKE 'orca_session_id:%' AND to_handle LIKE 'orca_session_id:%' ORDER BY rowid DESC LIMIT 40;"
    try {
      const [rowsRaw, peersRaw] = await Promise.all([
        run(sqlite, ['-readonly', '-json', ORCH_DB, sql]),
        run(sqlite, ['-readonly', '-json', ORCH_DB, peerSql])
      ])
      for (const r of (rowsRaw.trim() ? JSON.parse(rowsRaw) : []) as any[]) {
        const title = String(r.task_title ?? '')
        const who = title.match(/你叫「([^」]{1,14})」/)?.[1]
        const name = who ? titleOf(who)
          : r.assignee_orca_session_id && known.get(r.assignee_orca_session_id)?.name ? known.get(r.assignee_orca_session_id)!.name
          : title ? short(title) : ''
        if (name) {
          for (const k of [r.assignee_handle, r.dispatch_id && 'dispatch:' + r.dispatch_id, r.assignee_orca_session_id && 'orca_session_id:' + r.assignee_orca_session_id]) {
            if (k) places.set(k, name)
          }
        }
        if (r.run_id && r.coordinator_orca_session_id) runCoord.set('run:' + r.run_id, 'orca_session_id:' + r.coordinator_orca_session_id)
      }
      const pRows = (peersRaw.trim() ? JSON.parse(peersRaw) : []) as { from_handle?: string; to_handle?: string }[]
      peerPairs = pRows.filter((r) => r.from_handle && r.to_handle).map((r) => [r.from_handle!, r.to_handle!])
      namesVersion++
    } catch {}
  }

  async function refreshFeed() {
    if (reading) return
    reading = true
    try {
      const changed = mtime(ORCH_DB + '-wal') + ':' + mtime(ORCH_DB)
      let fresh = false
      if (changed !== mailStamp && Date.now() - mailAt > 1000) {
        mailAt = Date.now()
        try {
          let rows: any[] = []
          if (existsSync(ORCH_DB)) {
            const sql = "SELECT id, type, from_handle, to_handle, subject, body, created_at FROM messages WHERE from_handle != 'orca:items' ORDER BY rowid DESC LIMIT 100;"
            const out = await run(sqlite, ['-readonly', '-json', ORCH_DB, sql])
            if (out.trim()) rows = JSON.parse(out)
          }
          if (!rows.length) {
            rows = JSON.parse(await run(cli, ['orchestration', 'inbox', '--limit', '80', '--full', '--json'])).result.messages
          }
          const toMs = (s: unknown) => {
            const v = String(s ?? '').trim()
            if (!v) return 0
            return Date.parse(v.includes('T') ? v : v.replace(' ', 'T') + 'Z') || 0
          }
          mail = rows
            .filter((m: any) => !String(m.subject ?? '').startsWith('[hive] '))
            .map((m: any) => ({
              id: m.id, at: toMs(m.created_at), from: m.from_handle ?? '', to: m.to_handle ?? '',
              type: m.type, subject: clip(m.subject, 120), body: clip(m.body, 1200)
            }))
          await loadOrchNames()
          mailStamp = changed
          fresh = true
        } catch {}
      }
      if (fresh || mtime(EVENTS) !== linesStamp) {
        linesStamp = mtime(EVENTS)
        let lines: Msg[] = []
        const seenIds = new Set<string>()
        try {
          lines = readFileSync(EVENTS, 'utf8').trim().split('\n').slice(-160).flatMap((l) => {
            try {
              const m = JSON.parse(l) as Msg
              if (seenIds.has(m.id)) return []
              seenIds.add(m.id)
              if (m.type === 'prompt' && /^\s*(Continue work from the prior Orca session|This session is being continued)/.test(m.body || m.subject)) return []
              if (m.type === 'user' || m.type === 'tt' || m.from === 'tt' || m.from === 'me') {
                const rawText = m.body || m.subject
                const parsed = parseOrcaMail(rawText)
                if (parsed) {
                  if (mail.some((x) => x.from === parsed.from && x.type === parsed.type)) return []
                  return [{ ...m, from: parsed.from, type: parsed.type, subject: clip(parsed.subject, 120), body: clip(parsed.body, 800) }]
                }
                if (isSystemPrompt(rawText)) return []
                return [{ ...m, from: 'me' }]
              }
              return [m]
            } catch { return [] }
          })
        } catch {}
        lines = [...lines.filter((m) => m.type !== 'status'), ...lines.filter((m) => m.type === 'status' && m.subject !== '做完一轮').slice(-10)]
        raw = [...mail, ...lines].sort((a, b) => b.at - a.at).slice(0, 120)
        rawVersion++
      }
    } finally { reading = false }
  }

  const label = (id: string) => {
    if (id === 'me' || id === 'tt') return 'me'
    if (places.has(id)) return places.get(id)!
    const coord = runCoord.get(id)
    if (coord) {
      const hit = places.get(coord) ?? known.get(coord.replace(/^orca_session_id:/, ''))?.name
      if (hit) return hit
    }
    return id.startsWith('run:') ? '协调者' : id.startsWith('orca:') ? 'Orca'
      : /^(dispatch:|structworker_)/.test(id) ? '子任务·' + id.replace(/^dispatch:|^structworker_/, '').replace(/^ctx_/, '').slice(0, 4)
      : /^(orca_session_id:|term_)/.test(id) ? id.replace(/^orca_session_id:|^term_/, '').slice(0, 6) : clip(titleOf(id), 24)
  }

  function labelled() {
    const key = rawVersion + ':' + namesVersion + ':' + places.size + ':' + runCoord.size
    if (key !== feedKey) {
      feedKey = key
      feed = raw.map((m) => ({ ...m, from: label(m.from), to: label(m.to) }))
    }
    return { feed, version: rawVersion * 100000 + namesVersion * 100 + (places.size + runCoord.size) % 100 }
  }

  void loadOrchNames().then(() => enrich(0)).then(scan).then(refreshFeed)
  const watcher = setInterval(() => {
    const watching = Date.now() - viewedAt < 6000
    if (Date.now() - scanAt >= (watching ? 2500 : 15000)) void scan()
    if (watching) void refreshFeed()
  }, 1500)

  // ---- process list & cached macOS app icons ----
  let procs: ReturnType<typeof parseProcs> = []
  const appIcons = new Map<string, string>()
  const ICON_DIR = join(DIR, 'icons')
  async function loadIcon(app: string) {
    appIcons.set(app, '')
    try {
      mkdirSync(ICON_DIR, { recursive: true, mode: 0o700 })
      const res = join(app, 'Contents/Resources')
      const listed = (await run('/usr/bin/plutil', ['-extract', 'CFBundleIconFile', 'raw', join(app, 'Contents/Info.plist')])).trim()
      const icns = [listed, listed + '.icns', 'AppIcon.icns'].map((f) => join(res, f)).find((f) => f.endsWith('.icns') && existsSync(f))
      if (!icns) return
      const png = join(ICON_DIR, app.replace(/[^A-Za-z0-9]+/g, '_').slice(-80) + '.png')
      if (!existsSync(png)) await run('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '32', icns, '--out', png])
      appIcons.set(app, 'data:image/png;base64,' + readFileSync(png).toString('base64'))
    } catch {}
  }
  const withIcons = () => procs.map((p) => {
    const app = p.path.match(/^(.*?\.app)\//)?.[1]
    if (app && !appIcons.has(app)) void loadIcon(app)
    const mark = /claude/i.test(p.name) ? 'claude' : /^agy|antigravity/i.test(p.name) ? 'antigravity' : /codex/i.test(p.name) ? 'codex' : /^(omp|pi)$/.test(p.name) ? 'pi'
      : /^\/(System|usr\/libexec|usr\/sbin|sbin)\//.test(p.path) ? 'system' : 'term'
    return { pid: p.pid, name: p.name, cpu: p.cpu, mb: p.mb, mark, icon: (app && appIcons.get(app)) || '' }
  })
  let procsAt = 0

  // ---- fan control (supports custom LOAD_SWARM_FAN_CMD, passwordless sudo smc, or Stats.app) ----
  const toSmcHex = (rpm: number) => Math.round(rpm * 4).toString(16).padStart(4, '0')
  async function setFan(mode: 'auto' | 'mid' | 'max') {
    const fans = history.at(-1)?.fans ?? []
    const custom = process.env.LOAD_SWARM_FAN_CMD
    if (custom) {
      const r = await runCheck('/bin/sh', ['-c', `${custom} ${mode}`])
      if (r.ok) { fanMode = mode; return { ok: true, mode, msg: '' } }
      return { ok: false, mode: fanMode, reason: 'cmd_failed', msg: r.err.trim() || '自定义风扇命令失败', hasStats: !!statsApp }
    }
    if (smcBin) {
      const cmds: string[][] = []
      const count = Math.max(1, fans.length)
      for (let i = 0; i < count; i++) {
        const maxRpm = fans[i]?.maxRpm ?? 6000
        if (mode === 'auto') {
          cmds.push(['-n', smcBin, '-k', `F${i}Md`, '-w', '00'])
        } else {
          const target = mode === 'max' ? maxRpm : Math.round(maxRpm * 0.55)
          cmds.push(['-n', smcBin, '-k', `F${i}Md`, '-w', '01'])
          cmds.push(['-n', smcBin, '-k', `F${i}Tg`, '-w', toSmcHex(target)])
        }
      }
      let allOk = true
      let err = ''
      for (const args of cmds) {
        const r = await runCheck('/usr/bin/sudo', args)
        if (!r.ok) { allOk = false; err = r.err; break }
      }
      if (allOk) { fanMode = mode; return { ok: true, mode, msg: '' } }
      return { ok: false, mode: fanMode, reason: 'needs_sudo', msg: '需要免密 sudo 权限运行 smc（见 README）或直接用 Stats 控风', detail: err.slice(0, 120), hasStats: !!statsApp }
    }
    return { ok: false, mode: fanMode, reason: 'no_helper', msg: statsApp ? 'macOS 控风扇需要 SMC 权限：可点右侧打开 Stats，或按 README 装 smc' : 'macOS 控风扇需要安装 smc 工具或 Stats.app（见 README）', hasStats: !!statsApp }
  }

  const sessionsSummary = () => {
    const working = liveSessions.filter((s) => s.state === 'working').length
    const waiting = liveSessions.filter((s) => s.state === 'waiting').length
    const idle = liveSessions.filter((s) => s.state === 'done').length
    return { working, waiting, idle, open: liveSessions.length, list: liveSessions.slice(0, 16) }
  }

  // ---- panel RPC handlers ----
  orca.panels.handle('ui', (input) => {
    const i = (input ?? {}) as Partial<typeof ui>
    if (i.tab === 'load' || i.tab === 'swarm' || i.tab === 'msgs') ui.tab = i.tab
    if (typeof i.top === 'boolean') ui.top = i.top
    if (Array.isArray(i.places)) ui.places = i.places.slice(0, 12).map((p) => clip(p, 40))
    if (typeof i.hideDone === 'boolean') ui.hideDone = i.hideDone
    if (typeof i.split === 'number') ui.split = Math.round(i.split)
    if (i.pos && typeof i.pos === 'object' && JSON.stringify(i.pos).length < 24000) ui.pos = i.pos
    if (Array.isArray(i.bar)) { ui.bar = (Object.keys(BAR) as BarKey[]).filter((k) => i.bar!.includes(k)); drawBar() }
    saveUi()
    return ui
  })

  orca.panels.handle('fan', async (input) => {
    const action = String((input as { action?: unknown })?.action ?? '')
    if (action === 'open-stats' && statsApp) {
      await run('/usr/bin/open', ['-a', statsApp])
      return { ok: true, opened: 'Stats', mode: fanMode }
    }
    const mode = (input as { mode?: unknown })?.mode
    if (mode !== 'auto' && mode !== 'mid' && mode !== 'max') throw new Error('invalid fan mode')
    return setFan(mode)
  })

  orca.panels.handle('rename', (input) => {
    const rawId = clip((input as { id?: unknown })?.id, 200).trim()
    const rawOld = clip((input as { oldName?: unknown })?.oldName, 80).trim()
    const next = clip((input as { name?: unknown })?.name, 14).trim()
    if (!rawId && !rawOld) throw new Error('missing node id')
    if (!next) throw new Error('empty name')
    const target = agents.find((a) => (rawId && a.id === rawId) || (!rawId && a.name === rawOld))
    const id = target?.id ?? rawId
    const meta = known.get(id)
    if (!meta) throw new Error('unknown node')
    const oldName = target?.name ?? meta.name
    if (oldName === next) return JSON.parse(JSON.stringify({ ok: true, id, oldName, name: next, agents, ui }))
    meta.name = next
    meta.customName = next
    if (meta.who) places.set(meta.who, next)
    const x = extras.get(id)
    if (x?.address) places.set(x.address, next)
    migrateName(oldName, next)
    for (const a of agents) {
      if (a.id === id) a.name = next
      if (a.peerWith?.includes(oldName)) a.peerWith = a.peerWith.map((p) => (p === oldName ? next : p))
    }
    for (const s of liveSessions) if (s.id === id) s.name = next
    const seenEntry = lastSeen.get(id)
    if (seenEntry) seenEntry.agent.name = next
    saveAgents()
    saveUi()
    uiDirty = false
    namesVersion++
    return JSON.parse(JSON.stringify({ ok: true, id, oldName, name: next, agents, ui }))
  })

  orca.panels.handle('remove', (input) => {
    const rawId = clip((input as { id?: unknown })?.id, 200).trim()
    const rawName = clip((input as { name?: unknown })?.name, 80).trim()
    if (!rawId && !rawName) throw new Error('missing node id')
    const target = agents.find((a) => (rawId && a.id === rawId) || (!rawId && a.name === rawName))
    const id = target?.id ?? rawId
    const name = target?.name ?? known.get(id)?.name ?? rawName
    const activeIds = new Set(agents.filter((a) => a.id !== id).map((a) => a.id))
    const activeNames = new Set(agents.filter((a) => a.id !== id).map((a) => a.name))
    const dropIds = new Set<string>()
    if (id) dropIds.add(id)
    if (name && !activeNames.has(name)) {
      for (const [k, v] of known) if (v.name === name && !activeIds.has(k)) dropIds.add(k)
    }
    const removedEntries: [string, Meta][] = []
    for (const k of dropIds) {
      const meta = known.get(k)
      if (meta) { removedEntries.push([k, meta]); known.delete(k) }
      lastSeen.delete(k)
      extras.delete(k)
      talk.delete(k)
      seenState.delete(k)
    }
    if (name && !activeNames.has(name)) {
      for (const [k, v] of places) if (v === name) places.delete(k)
    }
    const rest = agents.filter((a) => !dropIds.has(a.id))
    const fallbackLead = rest.find((a) => !a.hive && !a.parent)?.id
    agents = rest.map((a) => (a.parent && dropIds.has(a.parent) ? { ...a, parent: a.hive ? fallbackLead : undefined } : a))
    const removedPos: Record<string, unknown> = {}
    if (name && !activeNames.has(name)) {
      for (const [layout, map] of Object.entries(ui.pos)) {
        if (map && typeof map === 'object' && name in (map as Record<string, unknown>)) {
          removedPos[layout] = (map as Record<string, unknown>)[name]
          delete (map as Record<string, unknown>)[name]
        }
      }
    }
    ui.removed = [...ui.removed.filter((x) => !dropIds.has(x)), ...dropIds].slice(-200)
    saveAgents()
    saveUi()
    namesVersion++
    return JSON.parse(JSON.stringify({ ok: true, id, name, ids: [...dropIds], entries: removedEntries, pos: removedPos, agents, ui }))
  })

  orca.panels.handle('restore', async (input) => {
    const i = (input ?? {}) as { ids?: string[]; name?: string; entries?: [string, Meta][]; pos?: Record<string, unknown> }
    const ids = Array.isArray(i.ids) ? i.ids.map((x) => clip(x, 200)) : []
    const drop = new Set(ids)
    ui.removed = ui.removed.filter((x) => !drop.has(x))
    if (Array.isArray(i.entries)) {
      for (const [k, v] of i.entries) if (typeof k === 'string' && v && typeof v === 'object') known.set(k, v)
    }
    if (i.name && i.pos && typeof i.pos === 'object') {
      for (const [layout, cell] of Object.entries(i.pos)) {
        const map = (ui.pos[layout] ??= {}) as Record<string, unknown>
        if (map && typeof map === 'object') map[i.name] = cell
      }
    }
    saveAgents()
    saveUi()
    await scan()
    namesVersion++
    return JSON.parse(JSON.stringify({ ok: true, agents, ui }))
  })

  orca.panels.handle('snapshot', async (input) => {
    const { version: seen, view } = (input ?? {}) as { version?: number; view?: string }
    const computer = view !== 'swarm' && view !== 'msgs'
    viewedAt = Date.now()
    if (computer && Date.now() - procsAt > 5000) {
      procsAt = Date.now()
      procs = parseProcs(await run('/bin/ps', ['-Axo', 'pid=,pcpu=,rss=,comm=']))
      readDisk()
    }
    const now = labelled()
    const latest = history.at(-1) ?? null
    const cleanAgents = agents.map((a) => ({
      id: a.id, name: a.name, kind: a.kind, state: a.state, since: a.since,
      task: a.task, place: a.place, parent: a.parent ?? null, doing: a.doing,
      hive: !!a.hive, peer: !!a.peer, peerWith: a.peerWith ?? [], result: a.result ?? ''
    }))
    return {
      sensor: latest && Date.now() - latest.at < 20000 ? 'macmon' : 'none',
      cores: cpus().length,
      now: latest,
      history: history.slice(-30).map((m) => [m.cpu, m.gpu, m.temp, m.mem, m.power ?? null, m.fan ?? null]),
      disk,
      fanControl: { mode: fanMode, hasSmc: !!smcBin || !!process.env.LOAD_SWARM_FAN_CMD, hasStats: !!statsApp },
      sessions: sessionsSummary(),
      ui,
      procs: computer ? withIcons() : null,
      agents: cleanAgents,
      version: now.version,
      feed: seen !== now.version ? now.feed : null
    }
  })

  orca.panels.handle('detail', async (input) => {
    const id = String((input as { id?: unknown })?.id ?? '')
    await enrich(4000)
    const x = extras.get(id)
    return { id, tool: x?.tool ?? '', turns: talk.get(id) ?? [] }
  })

  orca.commands.register('open', () => {
    const m = history.at(-1)
    const s = sessionsSummary()
    return m
      ? `温度 ${m.temp ?? '–'}° · CPU ${m.cpu ?? '–'}% · 功耗 ${m.power ?? '–'}W · 工作中 ${s.working} / 未关闭 ${s.open}`
      : `工作中 ${s.working} / 空闲 ${s.idle} / 未关闭 ${s.open}`
  })

  stop = () => {
    stopped = true
    clearInterval(watcher)
    clearTimeout(restart)
    child?.kill('SIGTERM')
  }
}

export function deactivate() {
  stop?.()
}
