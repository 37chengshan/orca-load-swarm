// Pure logic: no I/O, so it can be tested without Orca.
export type FanInfo = { name: string; rpm: number; maxRpm: number }
export type Metrics = {
  at: number
  cpu: number | null
  gpu: number | null
  temp: number | null
  mem: number | null
  ramUsed?: number
  ramTotal?: number
  swapUsed?: number
  swapTotal?: number
  power?: number | null
  chipPower?: number | null
  cpuPower?: number | null
  gpuPower?: number | null
  battery?: number | null
  plugged?: boolean | null
  fan?: number | null
  fanMax?: number | null
  fans?: FanInfo[]
}

const round1 = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null)

export function parseMacmon(line: string, at = Date.now()): Metrics | null {
  try {
    const j = JSON.parse(line)
    const pct = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) : null)
    const t = j.temp ?? {}
    const temps = [t.cpu_temp_avg, t.gpu_temp_avg].filter((v) => typeof v === 'number' && v > 0)
    const fans: FanInfo[] = Array.isArray(j.fans)
      ? j.fans
          .filter((f: any) => f && typeof f.rpm === 'number')
          .map((f: any, idx: number) => ({
            name: String(f.name ?? 'fan' + idx),
            rpm: Math.round(f.rpm),
            maxRpm: typeof f.max_rpm === 'number' && f.max_rpm > 0 ? Math.round(f.max_rpm) : 6000
          }))
      : []
    const fan = fans.length ? Math.max(...fans.map((f) => f.rpm)) : null
    const fanMax = fans.length ? Math.max(...fans.map((f) => f.maxRpm)) : null
    const sysPower = round1(j.sys_power)
    const allPower = round1(j.all_power)
    return {
      at,
      cpu: pct(j.cpu_active_ratio),
      gpu: pct(j.gpu_active_ratio),
      temp: temps.length ? Math.round(Math.max(...temps)) : null,
      mem: j.memory?.pressure_percent ?? null,
      ramUsed: j.memory?.ram_usage,
      ramTotal: j.memory?.ram_total,
      swapUsed: j.memory?.swap_usage,
      swapTotal: j.memory?.swap_total,
      power: sysPower ?? allPower,
      chipPower: round1(j.chip_power ?? j.all_power),
      cpuPower: round1(j.cpu_power),
      gpuPower: round1(j.gpu_power),
      battery: typeof j.battery_percent === 'number' ? Math.round(j.battery_percent) : null,
      plugged: typeof j.battery_plugged === 'boolean' ? j.battery_plugged : null,
      fan,
      fanMax,
      fans
    }
  } catch {
    return null
  }
}

export function parseProcs(ps: string, n = 6) {
  return ps.split('\n').map((l) => l.match(/^\s*(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/)).filter((m) => m != null)
    .map((m) => ({ pid: +m[1], cpu: +m[2], mb: Math.round(+m[3] / 1024), name: m[4].split('/').pop() as string, path: m[4] }))
    .filter((p) => p.name !== 'ps').sort((a, b) => b.cpu - a.cpu).slice(0, n)
}

/** Orca delivers orchestration mail into a chat session as a "──── From: NAME (handle) (type) ────" prompt. */
export function parseOrcaMail(text: string): { from: string; type: string; subject: string; body: string } | null {
  const m = text.match(/^\s*[─—-]{3,}\s*From:\s*[^(\n]+?\(([^)\s]+)\)(?:\s*\[[^\]]+\])?\s*\(([^)\s]+)\)\s*[─—-]{3,}\s*([\s\S]*)$/)
  if (!m) return null
  const rest = m[3].trim()
  const sub = rest.match(/^Subject:\s*([^\n]*)(?:\n([\s\S]*))?$/)
  if (sub) {
    const line = sub[1].trim()
    const body = (sub[2] ?? '').trim()
    return { from: m[1], type: m[2], subject: line || body, body: body || line }
  }
  return { from: m[1], type: m[2], subject: rest, body: rest }
}

/** Auto-injected Orca / hook / session-handoff prompts that were not manually typed by the user. */
export function isSystemPrompt(text: string): boolean {
  if (!text) return true
  if (parseOrcaMail(text)) return true
  return /^\s*(<|You are working inside Orca|Continue work from the prior Orca session|This session is being continued|【蜂群协作|【hive】|【hive 自动同步】|【Gemini|Stop hook feedback:|\[Orca:|\[Message\]|Orca (changed|checked)|Your owner|Caveat:)/.test(text)
}
