import { assert, test } from 'orca/testing'
import { isSystemPrompt, parseMacmon, parseOrcaMail, parseProcs } from './core.ts'

test('reads macmon output including power, battery, memory, and fans', () => {
  const sample = JSON.stringify({
    cpu_active_ratio: 0.394,
    gpu_active_ratio: 0.46,
    temp: { cpu_temp_avg: 52.2, gpu_temp_avg: 46.8 },
    memory: { pressure_percent: 42, ram_usage: 18 * 2 ** 30, ram_total: 32 * 2 ** 30, swap_usage: 2 * 2 ** 30, swap_total: 8 * 2 ** 30 },
    sys_power: 38.45,
    all_power: 16.24,
    cpu_power: 9.12,
    gpu_power: 4.55,
    battery_percent: 87.4,
    battery_plugged: true,
    fans: [
      { name: 'Left', rpm: 2450, max_rpm: 5779 },
      { name: 'Right', rpm: 2620, max_rpm: 6241 }
    ]
  })
  const m = parseMacmon(sample)
  assert.ok(m)
  assert.deepEqual([m.cpu, m.gpu, m.temp, m.mem], [39, 46, 52, 42])
  assert.deepEqual([m.power, m.chipPower, m.cpuPower, m.gpuPower], [38.5, 16.2, 9.1, 4.6])
  assert.deepEqual([m.battery, m.plugged], [87, true])
  assert.deepEqual([m.fan, m.fanMax, m.fans.length], [2620, 6241, 2])
  assert.equal(parseMacmon('{broken'), null)
})

test('sorts processes by CPU', () => {
  const p = parseProcs('  1  2.0 1024 /sbin/launchd\n 42 99.5 2048 /Applications/A B.app/Contents/MacOS/A B\n')
  assert.deepEqual(p.map((x) => x.name), ['A B', 'launchd'])
})

test('parses Orca terminal-injected mail and filters system prompts', () => {
  const done = parseOrcaMail('──── From: STRUCTWORKER_C893628E-62A5-43A1-800C-6110A53B8709 (structworker_c893628e-62a5-43a1-800c-6110a53b8709) (worker_done) ──── Subject: 已按指示停手 已按协调者通知停在当前进度')
  assert.deepEqual(done, {
    from: 'structworker_c893628e-62a5-43a1-800c-6110a53b8709',
    type: 'worker_done',
    subject: '已按指示停手 已按协调者通知停在当前进度',
    body: '已按指示停手 已按协调者通知停在当前进度'
  })
  const esc = parseOrcaMail('──── From: STRUCTWORKER_02B4B24F (structworker_02b4b24f) [HIGH] (escalation) ────\nSubject: Worker stopped\nDetails here')
  assert.deepEqual(esc, { from: 'structworker_02b4b24f', type: 'escalation', subject: 'Worker stopped', body: 'Details here' })
  assert.equal(parseOrcaMail('普通用户消息'), null)
  assert.equal(isSystemPrompt('──── From: STRUCTWORKER_1 (structworker_1) (worker_done) ──── Subject: ok'), true)
  assert.equal(isSystemPrompt('Continue work from the prior Orca session using the context below.'), true)
  assert.equal(isSystemPrompt('Stop hook feedback: check item 94'), true)
  assert.equal(isSystemPrompt('【hive 自动同步】来自「性能」的新消息'), true)
  assert.equal(isSystemPrompt('帮我改一下这个按钮'), false)
})
