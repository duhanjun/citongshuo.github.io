// T-9: content consistency guards (filename date == front matter date,
// differentiated tags, and production future:false override).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const POSTS = path.join(ROOT, '_posts');

function readPost(file) {
  const text = fs.readFileSync(path.join(POSTS, file), 'utf8');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  assert.ok(match, `${file} missing front matter`);
  return match[1];
}

test('T-9 filename date matches front matter date', () => {
  const files = fs.readdirSync(POSTS).filter((f) => f.endsWith('.md'));
  assert.ok(files.length > 0);
  for (const file of files) {
    const nameDate = file.match(/^(\d{4}-\d{2}-\d{2})-/)?.[1];
    assert.ok(nameDate, `${file} missing filename date`);
    const fm = readPost(file);
    const dateLine = fm.match(/^date:\s*(\d{4}-\d{2}-\d{2})/m)?.[1];
    assert.equal(dateLine, nameDate, `${file} front matter date != filename date`);
  }
});

test('T-9 posts have differentiated tags (not all identical)', () => {
  const files = fs.readdirSync(POSTS).filter((f) => f.endsWith('.md'));
  const tagSets = files.map((file) => {
    const fm = readPost(file);
    const block = fm.match(/^tags:\s*\r?\n((?:\s*-\s*.+\r?\n?)+)/m)?.[1] || '';
    return [...block.matchAll(/^\s*-\s*(.+)$/gm)].map((m) => m[1].trim()).join('|');
  });
  assert.ok(tagSets.every((s) => s.length > 0), 'every post must have tags');
  assert.ok(new Set(tagSets).size > 1, 'all posts share identical tags');
});

test('T-9 production config disables future-dated posts', () => {
  const config = fs.readFileSync(path.join(ROOT, '_config.yml'), 'utf8');
  assert.match(config, /^future:\s*false\s*$/m);
});
