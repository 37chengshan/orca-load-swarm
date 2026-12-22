// Local preview: real panel and worker (real sensors); only Orca host RPCs are shimmed.
// bun checks/serve.ts  →  http://127.0.0.1:8793
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'

process.env.LOAD_SWARM_DIR = mkdtempSync(join(tmpdir(), 'load-swarm-try-'))
try { writeFileSync(join(process.env.LOAD_SWARM_DIR, 'titles.json'), readFileSync(join(homedir(), '.orca-load-swarm/titles.json'))) } catch {}
const worker = await import('../src/worker.ts')
const handlers: Record<string, (i: unknown) => unknown> = {}
let rows: any[] = []
const load = () => new Promise<void>((ok) => execFile('/Applications/Orca.app/Contents/Resources/bin/orca', ['worktree', 'ps', '--limit', '200', '--json'], { maxBuffer: 8 << 20 }, (_e, out) => { try { rows = JSON.parse(String(out)).result.worktrees } catch {} ok() }))
await load()
setInterval(load, 5000)
const host = async (m: string, p: any) => {
  if (m === 'workspace.list') return { workspaces: [{ id: 'try', hostId: 'local', name: 'try' }, ...rows.map((w) => ({ id: w.worktreeId, hostId: 'local', name: w.bot || w.displayName || w.repo, path: w.path, status: { state: (w.agents ?? []).length ? 'active' : 'inactive' } }))] }
  if (m === 'agents.list') return { agents: (rows.find((w) => w.worktreeId === p.workspaceId)?.agents ?? []).map((a: any) => ({ terminalId: a.address?.startsWith('term_') ? a.address : null, title: a.address?.startsWith('term_') ? a.conversationName : null, agent: a.agentType, state: a.state, stateStartedAt: a.stateStartedAt, sessionId: a.orcaSessionId, task: a.parentPaneKey ? { title: a.prompt } : null })) }
  return { ok: true }
}
worker.default({
  host: { call: host },
  hooks: { on() {} }, events: { on() {} }, commands: { register() {} },
  panels: { handle: (n: string, f: (i: unknown) => unknown) => (handlers[n] = f) }, log: console.log
} as any)

const shim = '<style>:root{--orca-background:#fff;--orca-foreground:#17181a;--orca-muted-foreground:#6b6f76;--orca-border:#e6e7ea;--orca-accent:#f1f2f4;--orca-ring:#6b6f76}</style>' +
  "<script>window.orca={plugin:{request:(n,i)=>fetch('/api/'+n,{method:'POST',body:JSON.stringify(i)}).then(r=>r.json())}}</" + 'script>'
const panel = join(import.meta.dir, '../panel')

Bun.serve({
  hostname: '127.0.0.1', port: 8793,
  async fetch(req) {
    const path = new URL(req.url).pathname
    if (path === '/') {
      const dark = new URL(req.url).searchParams.get('theme') === 'dark'
      const vars = dark ? '<style>:root{--orca-background:#161719;--orca-foreground:#e8e9eb;--orca-muted-foreground:#8d929a;--orca-border:#2a2c30;--orca-accent:#222428;--orca-ring:#8d929a}</style>' : ''
      const page = readFileSync(join(panel, 'index.html'), 'utf8').replace('</head>', shim + vars + '</head>').replace('<html lang="zh">', dark ? '<html lang="zh" class="dark">' : '<html lang="zh">')
      return new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } })
    }
    if (path === '/panel.js' || path === '/swarm.js' || path === '/icons.js' || path === '/md.js') return new Response(Bun.file(join(panel, path.slice(1))), { headers: { 'content-type': 'text/javascript' } })
    if (path.startsWith('/api/')) {
      const name = path.slice(5)
      if (!handlers[name]) return new Response('unknown', { status: 404 })
      const input = await req.json()
      return Response.json(await handlers[name](input))
    }
    return new Response('not found', { status: 404 })
  }
})
