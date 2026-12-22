import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'

test('snapshot returns session counts, disk stats, and fan control works with custom helper', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'load-swarm-snap-'))
  const logFile = join(dir, 'fan.log')
  process.env.LOAD_SWARM_DIR = dir
  process.env.LOAD_SWARM_GEMTASK = join(dir, 'gemtask')
  process.env.LOAD_SWARM_ORCH_DB = join(dir, 'no-orch.db')
  process.env.LOAD_SWARM_FAN_CMD = `sh -c 'echo "$1" >> "${logFile}"' _`
  const worker = await import('./worker.ts?snap=1')
  const mounted = await mountWorker(worker, {
    host: mockHost({
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'w1', kind: 'worktree', name: '主控', path: '/a', branch: 'main', hostId: 'local', status: { state: 'working', unread: false, terminalCount: 3, lastActivityAt: 1 } }
          ],
          truncated: false
        },
        'statusBar.update': { ok: true },
        'agents.list': {
          agents: [
            { terminalId: null, title: null, agent: 'claude', state: 'working', stateStartedAt: 1, sessionId: 's1', task: null },
            { terminalId: null, title: null, agent: 'codex', state: 'waiting', stateStartedAt: 2, sessionId: 's2', task: null },
            { terminalId: null, title: null, agent: 'omp', state: 'done', stateStartedAt: 3, sessionId: 's3', task: null }
          ]
        }
      }
    })
  })
  try {
    let snap: any
    for (let i = 0; i < 20; i++) {
      snap = await mounted.request('snapshot', { view: 'load', version: -1 })
      if (snap.sessions.open === 3) break
      await new Promise((r) => setTimeout(r, 150))
    }
    assert.deepEqual(
      { working: snap.sessions.working, waiting: snap.sessions.waiting, idle: snap.sessions.idle, open: snap.sessions.open },
      { working: 1, waiting: 1, idle: 1, open: 3 }
    )
    assert.ok(snap.disk && snap.disk.total > 0 && snap.disk.free >= 0)
    assert.equal(snap.fanControl.hasSmc, true)

    const fanRes = await mounted.request('fan', { mode: 'max' }) as any
    assert.equal(fanRes.ok, true)
    assert.equal(fanRes.mode, 'max')
    assert.equal(readFileSync(logFile, 'utf8').trim(), 'max')

    const snap2 = await mounted.request('snapshot', { view: 'load', version: snap.version }) as any
    assert.equal(snap2.fanControl.mode, 'max')
  } finally {
    delete process.env.LOAD_SWARM_FAN_CMD
    worker.deactivate()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('removing a node updates agents.json and ui.json immediately and prevents reappearance until restored', async () => {
  const d2 = mkdtempSync(join(tmpdir(), 'load-swarm-rm-'))
  process.env.LOAD_SWARM_DIR = d2
  process.env.LOAD_SWARM_GEMTASK = join(d2, 'gemtask')
  process.env.LOAD_SWARM_ORCH_DB = join(d2, 'no-orch.db')
  const worker = await import('./worker.ts?rm=1')
  const mounted = await mountWorker(worker, {
    host: mockHost({
      results: {
        'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: '游戏总监', path: '/a', branch: 'main', hostId: 'local', status: { state: 'working', unread: false, terminalCount: 2, lastActivityAt: 1 } }], truncated: false },
        'statusBar.update': { ok: true },
        'agents.list': {
          agents: [
            { terminalId: null, title: null, agent: 'claude', state: 'working', stateStartedAt: 1, sessionId: 's1', task: null },
            { terminalId: null, title: null, agent: 'claude', state: 'done', stateStartedAt: Date.now(), sessionId: 's2', task: null }
          ]
        }
      }
    })
  })
  try {
    let before: any
    for (let i = 0; i < 20; i++) {
      before = await mounted.request('snapshot', { view: 'swarm', version: -1 })
      if (before.agents.length === 2) break
      await new Promise((r) => setTimeout(r, 150))
    }
    assert.equal(before.agents.length, 2)
    const extra = before.agents.find((a: any) => a.id === 's2')
    assert.ok(extra)
    assert.equal(extra.name, '游戏总监 2')

    await mounted.request('ui', { pos: { '*@2': { '游戏总监': [1, 1], '游戏总监 2': [2, 1] } } })
    const removed = await mounted.request('remove', { id: 's2', name: '游戏总监 2' }) as any
    assert.equal(removed.ok, true)
    assert.equal(removed.agents.some((a: any) => a.id === 's2'), false)

    const savedAgents = JSON.parse(readFileSync(join(d2, 'agents.json'), 'utf8')) as [string, { name: string }][]
    assert.equal(savedAgents.some(([id]) => id === 's2'), false)
    const savedUi = JSON.parse(readFileSync(join(d2, 'ui.json'), 'utf8')) as any
    assert.equal(savedUi.removed.includes('s2'), true)
    assert.equal('游戏总监 2' in savedUi.pos['*@2'], false)

    await new Promise((r) => setTimeout(r, 2700))
    const afterTick = await mounted.request('snapshot', { view: 'swarm', version: -1 }) as any
    assert.equal(afterTick.agents.some((a: any) => a.id === 's2'), false)

    const restored = await mounted.request('restore', { ids: removed.ids, name: removed.name, entries: removed.entries, pos: removed.pos }) as any
    assert.equal(restored.ok, true)
    assert.equal(restored.agents.some((a: any) => a.id === 's2'), true)
    const uiAfterRestore = JSON.parse(readFileSync(join(d2, 'ui.json'), 'utf8')) as any
    assert.equal(uiAfterRestore.removed.includes('s2'), false)
    assert.deepEqual(uiAfterRestore.pos['*@2']['游戏总监 2'], [2, 1])
  } finally {
    worker.deactivate()
    rmSync(d2, { recursive: true, force: true })
  }
})

test('retains closed historical hive sessions from agents.json until manually removed', async () => {
  const d3 = mkdtempSync(join(tmpdir(), 'load-swarm-hist-'))
  process.env.LOAD_SWARM_DIR = d3
  process.env.LOAD_SWARM_GEMTASK = join(d3, 'gemtask')
  process.env.LOAD_SWARM_ORCH_DB = join(d3, 'no-orch.db')
  writeFileSync(join(d3, 'agents.json'), JSON.stringify([
    ['s-boss', { id: 's-boss', name: '主控', task: '', seq: 1, kind: 'claude', place: '主控', hive: false }],
    ['s-old', { id: 's-old', name: '历史建筑师', task: '【蜂群协作】你叫「历史建筑师」', seq: 2, who: '历史建筑师', kind: 'omp', place: 'Workspace', hive: true, since: 1000 }]
  ]))
  const worker = await import('./worker.ts?hist=1')
  const mounted = await mountWorker(worker, {
    host: mockHost({
      results: {
        'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: '主控', path: '/a', branch: 'main', hostId: 'local', status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: 1 } }], truncated: false },
        'statusBar.update': { ok: true },
        'agents.list': { agents: [{ terminalId: null, title: null, agent: 'claude', state: 'working', stateStartedAt: 10, sessionId: 's-boss', task: null }] }
      }
    })
  })
  try {
    let snap: any
    for (let i = 0; i < 20; i++) {
      snap = await mounted.request('snapshot', { view: 'swarm', version: -1 })
      if (snap.agents.some((a: any) => a.id === 's-old')) break
      await new Promise((r) => setTimeout(r, 150))
    }
    const old = snap.agents.find((a: any) => a.id === 's-old')
    assert.ok(old)
    assert.equal(old.state, 'done')
    assert.equal(old.parent, 's-boss')

    await mounted.request('remove', { id: 's-old', name: '历史建筑师' })
    const after = await mounted.request('snapshot', { view: 'swarm', version: -1 }) as any
    assert.equal(after.agents.some((a: any) => a.id === 's-old'), false)
  } finally {
    worker.deactivate()
    rmSync(d3, { recursive: true, force: true })
  }
})

test('reopened worker shows working state even if its hive card still says 完工 from an earlier round', async () => {
  const { mkdirSync, utimesSync } = await import('node:fs')
  const d4 = mkdtempSync(join(tmpdir(), 'load-swarm-reopen-'))
  const proj = join(d4, 'proj')
  mkdirSync(join(proj, '.hive/cards'), { recursive: true })
  const card = join(proj, '.hive/cards/拼接师.json')
  writeFileSync(card, JSON.stringify({ id: '拼接师', state: '完工', doing: '第一轮已完工' }))
  // Card written 10 minutes ago (earlier round)
  const oldSec = Math.floor((Date.now() - 600000) / 1000)
  utimesSync(card, oldSec, oldSec)

  process.env.LOAD_SWARM_DIR = d4
  process.env.LOAD_SWARM_GEMTASK = join(d4, 'gemtask')
  process.env.LOAD_SWARM_ORCH_DB = join(d4, 'no-orch.db')
  const startedNow = Date.now()
  let liveState = 'working'
  const worker = await import('./worker.ts?reopen=1')
  const mounted = await mountWorker(worker, {
    host: mockHost({
      results: {
        'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'proj', path: proj, branch: 'main', hostId: 'local', status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: startedNow } }], truncated: false },
        'statusBar.update': { ok: true },
        'agents.list': () => ({
          agents: [{ terminalId: null, title: null, agent: 'antigravity', state: liveState, stateStartedAt: startedNow, sessionId: 's-reopen', task: { title: '【蜂群协作】你叫「拼接师」' } }]
        })
      }
    })
  })
  try {
    let snap: any
    for (let i = 0; i < 20; i++) {
      snap = await mounted.request('snapshot', { view: 'swarm', version: -1 })
      if (snap.agents.some((a: any) => a.id === 's-reopen')) break
      await new Promise((r) => setTimeout(r, 150))
    }
    const reopened = snap.agents.find((a: any) => a.id === 's-reopen')
    assert.ok(reopened)
    assert.equal(reopened.state, 'working')
    assert.equal(snap.sessions.working, 1)

    // Once the worker writes a fresh 完工 card AFTER this round started and stops working, it becomes done.
    liveState = 'waiting'
    writeFileSync(card, JSON.stringify({ id: '拼接师', state: '完工', doing: '第二轮已完工' }))
    await new Promise((r) => setTimeout(r, 2700))
    const snapDone = await mounted.request('snapshot', { view: 'swarm', version: -1 }) as any
    assert.equal(snapDone.agents.find((a: any) => a.id === 's-reopen')?.state, 'done')

    // Manual rename persists to agents.json and migrates saved position in ui.json.
    await mounted.request('ui', { pos: { '*@2': { '拼接师': [2, 2] } } })
    const renamed = await mounted.request('rename', { id: 's-reopen', oldName: '拼接师', name: '桥梁师' }) as any
    assert.equal(renamed.ok, true)
    assert.equal(renamed.name, '桥梁师')
    const savedAgents = JSON.parse(readFileSync(join(d4, 'agents.json'), 'utf8')) as [string, { name: string; customName?: string }][]
    const entry = savedAgents.find(([id]) => id === 's-reopen')?.[1]
    assert.equal(entry?.name, '桥梁师')
    assert.equal(entry?.customName, '桥梁师')
    const savedUi = JSON.parse(readFileSync(join(d4, 'ui.json'), 'utf8')) as any
    assert.deepEqual(savedUi.pos['*@2']['桥梁师'], [2, 2])
    assert.equal('拼接师' in savedUi.pos['*@2'], false)

    // After another scan tick, the custom name stays intact.
    await new Promise((r) => setTimeout(r, 2700))
    const snapAfter = await mounted.request('snapshot', { view: 'swarm', version: -1 }) as any
    assert.equal(snapAfter.agents.find((a: any) => a.id === 's-reopen')?.name, '桥梁师')
  } finally {
    worker.deactivate()
    rmSync(d4, { recursive: true, force: true })
  }
})
