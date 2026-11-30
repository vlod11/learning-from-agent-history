import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scrub, clip } from '../scripts/scrub.mjs';
import { pathUnder, checkImportFile } from '../scripts/safe-paths.mjs';

test('redaction masks secrets, provider tokens and identifiers', () => {
  const cases = [
    ['password=hunter2', /hunter2/], ['"token": "a\\"b c"', /a\\"b/], ['session_string: abcdefgh', /abcdefgh/],
    ['Bearer abcdefgh12345678', /abcdefgh1234/], ['sk-ant-' + 'A'.repeat(24), /AAAA/], ['sk_live_' + 'D'.repeat(20), /DDDD/],
    ['npm_' + 'G'.repeat(36), /GGGG/], ['ya29.' + 'F'.repeat(25), /FFFF/], ['123456789:' + 'C'.repeat(35), /CCCC|123456789/],
    ['https://u:p@host.example', /u:p@/], ['https://x.example/?api_key=zzz', /zzz/], ['https://hooks.slack.com/services/T0/B0/xyz', /T0\/B0/],
    ['a.b@example.com', /example\.com/], ['10.0.0.1', /10\.0\.0\.1/], ['2001:db8::1', /db8/], ['fe80::1ff:fe23:4567:890a', /fe80/],
    ['+420 777 123 456', /777/],
  ];
  for (const [input, leaked] of cases) assert.doesNotMatch(scrub(input), leaked, input);
});

test('redaction leaves ordinary text, clock times and code alone, and collapses home folders', () => {
  assert.equal(scrub('meet at 12:30:45 and use std::vector'), 'meet at 12:30:45 and use std::vector');
  assert.equal(scrub('C:\\Users\\someone\\Projects\\x'), '~/Projects/x');
  assert.equal(scrub('/home/bob/file'), '~/file');
  assert.equal(clip('word '.repeat(100)).length, 160);
  assert.equal(clip('short'), 'short');
});

test('pathUnder allows Unicode and spaces but never leaves its base', () => {
  const base = mkdtempSync(join(tmpdir(), 'harness-paths-'));
  try {
    assert.ok(pathUnder(base, 'paměť', 'some-skill (1)').startsWith(base));
    assert.equal(pathUnder(base, '.'), pathUnder(base));
    for (const bad of ['..', '../x', 'a/../../x']) assert.throws(() => pathUnder(base, bad), /Refusing/);
    assert.throws(() => pathUnder(base, 'a:b'), /Refusing/);
  } finally { rmSync(base, {recursive:true, force:true}); }
});

test('checkImportFile accepts plain-named supported files only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-import-'));
  try {
    for (const name of ['conversations (1).json', 'paměť.md', 'notes.txt']) { writeFileSync(join(dir, name), 'x'); assert.equal(checkImportFile(join(dir, name)), join(dir, name)); }
    writeFileSync(join(dir, 'db.sqlite'), 'x'); assert.throws(() => checkImportFile(join(dir, 'db.sqlite')), /Unsupported/);
    assert.throws(() => checkImportFile(join(dir, 'missing.md')), /not found/);
    mkdirSync(join(dir, 'folder.md')); assert.throws(() => checkImportFile(join(dir, 'folder.md')), /not found/);
  } finally { rmSync(dir, {recursive:true, force:true}); }
});
