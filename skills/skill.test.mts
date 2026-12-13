// The account-level skill must match what claude.ai's upload accepts (checked against the docs on 2026-12-12):
// folder name = skill name, lowercase ASCII with hyphens, at most 64 characters; description at most 200 characters
// (the stricter of the two limits the docs give); only name and description in the frontmatter; SKILL.md under 500 lines;
// the zip holds the skill folder at its top level, never SKILL.md loose.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const dir = path.join(here, 'tawfeer')
const md = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')
const front = /^---\n([\s\S]*?)\n---\n/.exec(md)

test('frontmatter: name matches the folder, description within the limit, nothing else', () => {
  assert.ok(front, 'SKILL.md must start with YAML frontmatter')
  const keys = new Map(front![1]!.split('\n').map((l) => { const i = l.indexOf(':'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] as const }))
  assert.deepEqual([...keys.keys()], ['name', 'description'])
  const name = keys.get('name')!
  assert.match(name, /^[a-z0-9-]{1,64}$/)
  assert.equal(name, path.basename(dir))
  const desc = keys.get('description')!
  assert.ok([...desc].length <= 200, `description is ${[...desc].length} characters`)
  for (const trigger of ['سلّم', 'استدعي مهاراتك']) assert.ok(desc.includes(trigger), `the description names the trigger ${trigger}`)
})

test('size and references', () => {
  assert.ok(md.split('\n').length < 500)
  for (const m of md.matchAll(/`(references\/[\w.-]+)`/g)) assert.ok(fs.existsSync(path.join(dir, m[1]!)), `${m[1]} is referenced but missing`)
  assert.ok(!/sk-ant-|ghp_|password\s*[:=]/i.test(md), 'no credentials in a skill')
})

test('the handoff the skill writes is not mistaken for the mod\'s own, and the mod ignores it as a prompt only when it is the mod\'s', () => {
  assert.match(md, /TAWFEER MANUAL HANDOFF/)
  assert.ok(!/starts with `TAWFEER MANUAL HANDOFF[^`]*` \(written by the mod\)/.test(md))
})

test('dist zip: the skill folder is the top level, SKILL.md is never loose', () => {
  const zip = path.join(here, '..', 'dist', 'tawfeer-skill.zip')
  assert.ok(fs.existsSync(zip), 'run: node skills/pack.mjs')
  // bsdtar reads zips on Windows and macOS; GNU tar (Linux CI) cannot, so list with unzip there.
  const win = process.platform === 'win32'
  const r = win
    ? spawnSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-tf', zip], { encoding: 'utf8' })
    : process.platform === 'darwin' ? spawnSync('tar', ['-tf', zip], { encoding: 'utf8' }) : spawnSync('unzip', ['-Z1', zip], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const names = r.stdout.split('\n').map((x) => x.trim()).filter(Boolean)
  assert.ok(names.includes('tawfeer/SKILL.md'))
  assert.ok(names.every((n) => n.startsWith('tawfeer/')), names.join(','))
  assert.ok(!names.includes('SKILL.md'))
  // the zip holds exactly what is in the folder
  const onDisk = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => `tawfeer/${path.relative(dir, path.join(e.parentPath, e.name)).replace(/\\/g, '/')}`).sort()
  assert.deepEqual(names.filter((n) => !n.endsWith('/')).sort(), onDisk)
})
