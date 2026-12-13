// Builds dist/tawfeer-skill.zip: the account-level skill, as claude.ai's skill upload expects it.
// The zip holds the skill FOLDER at its top level (tawfeer/SKILL.md, tawfeer/references/...), never the files loose.
// Run from anywhere: node skills/pack.mjs
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const out = path.resolve(here, '..', 'dist', 'tawfeer-skill.zip')
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.rmSync(out, { force: true })
// bsdtar (shipped with Windows 10+, macOS and most Linux) writes a real zip with forward-slash entry names.
const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
const r = spawnSync(tar, ['-a', '-c', '-f', out, '-C', here, 'tawfeer'], { encoding: 'utf8' })
if (r.status !== 0) { console.error(r.stderr || 'tar failed'); process.exit(1) }
console.log(`wrote ${out} (${fs.statSync(out).size} bytes)`)
