import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAutoModeEntry } from './register.ts'

test('AutoMode is recognised by its short name and by its full plugin id', () => {
  for (const p of ['automode', 'automode@automode', 'AutoMode@automode']) assert.equal(isAutoModeEntry(p), true, p)
})

test('other plugins and odd values are not AutoMode', () => {
  for (const p of ['automode-fable', 'automode-fable@fable-mods', 'tawfeer@tawfeer', '', undefined, null, 5]) assert.equal(isAutoModeEntry(p), false, String(p))
})
