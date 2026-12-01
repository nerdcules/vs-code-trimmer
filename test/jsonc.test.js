import assert from 'node:assert/strict';
import test from 'node:test';
import { JsoncError, parseJsonc, setTopLevel } from '../src/jsonc.js';

const SAMPLE = `{
  // editor
  "editor.fontSize": 14, // keep me
  /* block
     comment */
  "files.exclude": { "**/.git": true, },
  "list": [1, 2, 3,],
  "url": "http://example.com/a//b", /* not a comment inside the string above */
}
`;

test('parses comments, trailing commas and strings containing //', () => {
  const { value } = parseJsonc(SAMPLE);
  assert.deepEqual(value, {
    'editor.fontSize': 14,
    'files.exclude': { '**/.git': true },
    list: [1, 2, 3],
    url: 'http://example.com/a//b',
  });
});

test('empty and comment-only files parse as an empty object', () => {
  assert.deepEqual(parseJsonc('').value, {});
  assert.deepEqual(parseJsonc('  // nothing here\n').value, {});
});

test('rejects malformed input', () => {
  assert.throws(() => parseJsonc('{ "a": }'), JsoncError);
  assert.throws(() => parseJsonc('{ "a": 1 } extra'), JsoncError);
  assert.throws(() => parseJsonc('{ "a": "unterminated }'), JsoncError);
  assert.throws(() => parseJsonc('{ /* open'), JsoncError);
});

test('replacing a value touches only that value', () => {
  const out = setTopLevel(SAMPLE, 'editor.fontSize', 12);
  assert.equal(out, SAMPLE.replace('"editor.fontSize": 14,', '"editor.fontSize": 12,'));
});

test('adding a key keeps every comment and matches the indent', () => {
  const out = setTopLevel(SAMPLE, 'search.followSymlinks', false);
  assert.equal(parseJsonc(out).value['search.followSymlinks'], false);
  for (const fragment of ['// editor', '// keep me', '/* block', '/* not a comment inside the string above */']) {
    assert.ok(out.includes(fragment), `lost: ${fragment}`);
  }
  assert.match(out, /\n  "search\.followSymlinks": false\n}\n$/);
});

test('adding after a last property with no trailing comma inserts one before its line comment', () => {
  const text = '{\n\t"a": 1 // note\n}\n';
  const out = setTopLevel(text, 'b', { x: true });
  assert.equal(out, '{\n\t"a": 1, // note\n\t"b": {\n\t\t"x": true\n\t}\n}\n');
});

test('handles single-line, empty-object and empty files', () => {
  assert.deepEqual(parseJsonc(setTopLevel('{"a":1}', 'b', 2)).value, { a: 1, b: 2 });
  assert.deepEqual(parseJsonc(setTopLevel('{}', 'b', 2)).value, { b: 2 });
  assert.deepEqual(parseJsonc(setTopLevel('{\n  // todo\n}', 'b', 2)).value, { b: 2 });
  assert.ok(setTopLevel('{\n  // todo\n}', 'b', 2).includes('// todo'));
  assert.deepEqual(parseJsonc(setTopLevel('', 'b', 2)).value, { b: 2 });
});

test('preserves CRLF line endings and a BOM', () => {
  const text = '﻿{\r\n    "a": 1\r\n}\r\n';
  const out = setTopLevel(text, 'b', { c: 1 });
  assert.ok(out.startsWith('﻿'));
  assert.ok(!/[^\r]\n/.test(out), 'found a bare LF');
  assert.deepEqual(parseJsonc(out).value, { a: 1, b: { c: 1 } });
});

test('refuses a settings file whose root is not an object', () => {
  assert.throws(() => setTopLevel('[1, 2]', 'a', 1), JsoncError);
});

test('undoing an edit by re-setting the old value restores the text exactly', () => {
  const changed = setTopLevel(SAMPLE, 'editor.fontSize', 20);
  assert.equal(setTopLevel(changed, 'editor.fontSize', 14), SAMPLE);
});
