#!/usr/bin/env node
// Any agent or script can show up in the panel: node say.mjs <from> <to> <text>
import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
const [from, to, ...words] = process.argv.slice(2)
if (!from || !to || !words.length) { console.error('usage: say.mjs <from> <to> <text>'); process.exit(2) }
const dir = process.env.LOAD_SWARM_DIR || join(homedir(), '.orca-load-swarm')
mkdirSync(dir, { recursive: true, mode: 0o700 })
const text = words.join(' ')
appendFileSync(join(dir, 'events.jsonl'), JSON.stringify({ id: 's' + Date.now().toString(36) + process.pid, at: Date.now(), from, to, type: 'say', subject: text.slice(0, 120), body: text.slice(0, 400) }) + '\n', { mode: 0o600 })
