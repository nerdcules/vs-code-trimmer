// Minimal JSON-with-comments support for VS Code's settings.json: a parser that
// tolerates comments and trailing commas, and an editor that sets one top-level
// key by splicing text so everything else in the file is left untouched.

import { isDeepStrictEqual } from 'node:util';

export class JsoncError extends Error {}

export function parseJsonc(text) {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const props = [];
  let rootStart = null;
  let rootEnd = null;
  let rootTrailingComma = null;

  const fail = (msg) => {
    throw new JsoncError(`${msg} at offset ${i}`);
  };

  function ws() {
    for (;;) {
      const c = text[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
        i++;
      } else if (c === '/' && text[i + 1] === '/') {
        while (i < text.length && text[i] !== '\n') i++;
      } else if (c === '/' && text[i + 1] === '*') {
        const end = text.indexOf('*/', i + 2);
        if (end < 0) fail('Unterminated comment');
        i = end + 2;
      } else {
        break;
      }
    }
  }

  function str() {
    const start = i;
    i++;
    while (i < text.length && text[i] !== '"') {
      if (text[i] === '\n') fail('Unterminated string');
      if (text[i] === '\\') i++;
      i++;
    }
    if (i >= text.length) fail('Unterminated string');
    i++;
    try {
      return JSON.parse(text.slice(start, i));
    } catch {
      i = start;
      return fail('Invalid string');
    }
  }

  function value(depth) {
    ws();
    const c = text[i];
    if (c === '{') return obj(depth);
    if (c === '[') return arr(depth);
    if (c === '"') return str();
    const m = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i, i + 64));
    if (!m) fail('Unexpected token');
    i += m[0].length;
    return JSON.parse(m[0]);
  }

  function obj(depth) {
    const start = i;
    i++;
    const out = {};
    let lastComma = null;
    for (;;) {
      ws();
      if (text[i] === '}') {
        i++;
        break;
      }
      if (text[i] !== '"') fail('Expected property name');
      const keyStart = i;
      const key = str();
      ws();
      if (text[i] !== ':') fail("Expected ':'");
      i++;
      ws();
      const valueStart = i;
      const v = value(depth + 1);
      const valueEnd = i;
      Object.defineProperty(out, key, { value: v, enumerable: true, writable: true, configurable: true });
      if (depth === 0) props.push({ key, keyStart, valueStart, valueEnd });
      ws();
      lastComma = null;
      if (text[i] === ',') {
        lastComma = i;
        i++;
      } else if (text[i] !== '}') {
        fail("Expected ',' or '}'");
      }
    }
    if (depth === 0) {
      rootStart = start;
      rootEnd = i;
      rootTrailingComma = lastComma;
    }
    return out;
  }

  function arr(depth) {
    i++;
    const out = [];
    for (;;) {
      ws();
      if (text[i] === ']') {
        i++;
        break;
      }
      out.push(value(depth + 1));
      ws();
      if (text[i] === ',') i++;
      else if (text[i] !== ']') fail("Expected ',' or ']'");
    }
    return out;
  }

  ws();
  if (i >= text.length) return { value: {}, props, rootStart: null, rootEnd: null, rootTrailingComma: null };
  const result = value(0);
  ws();
  if (i < text.length) fail('Unexpected content after the root value');
  return { value: result, props, rootStart, rootEnd, rootTrailingComma };
}

/**
 * Return `text` with top-level `key` set to `value`. Only the affected value
 * (or one inserted line) changes; comments and formatting elsewhere survive.
 */
export function setTopLevel(text, key, value) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const doc = parseJsonc(text);

  let indent = '    ';
  if (doc.props.length) {
    const first = doc.props[0].keyStart;
    const lineStart = text.lastIndexOf('\n', first - 1) + 1;
    const lead = text.slice(lineStart, first);
    if (lineStart > 0 && /^[ \t]+$/.test(lead)) indent = lead;
  }
  const rendered = JSON.stringify(value, null, indent).replace(/\n/g, eol + indent);
  const entry = `${JSON.stringify(key)}: ${rendered}`;

  let out;
  if (!isPlainObject(doc.value)) {
    throw new JsoncError('The settings file does not contain a JSON object');
  }
  if (doc.rootStart == null) {
    // Empty file (possibly only whitespace or comments).
    out = `${text}{${eol}${indent}${entry}${eol}}${eol}`;
  } else {
    const existing = doc.props.findLast((p) => p.key === key);
    if (existing) {
      out = text.slice(0, existing.valueStart) + rendered + text.slice(existing.valueEnd);
    } else if (doc.props.length === 0) {
      const inner = text.slice(doc.rootStart + 1, doc.rootEnd - 1);
      out = /^\s*$/.test(inner)
        ? `${text.slice(0, doc.rootStart + 1)}${eol}${indent}${entry}${eol}${text.slice(doc.rootEnd - 1)}`
        : `${text.slice(0, doc.rootStart + 1)}${eol}${indent}${entry}${text.slice(doc.rootStart + 1)}`;
    } else {
      const last = doc.props.at(-1);
      // Insert after the last property's line so a trailing `// comment` stays with it.
      const afterValue = doc.rootTrailingComma != null ? doc.rootTrailingComma + 1 : last.valueEnd;
      const comma = doc.rootTrailingComma != null ? '' : ',';
      let lineEnd = text.indexOf('\n', afterValue);
      if (lineEnd > 0 && text[lineEnd - 1] === '\r') lineEnd--;
      const tail = lineEnd < 0 ? '' : text.slice(afterValue, lineEnd);
      const closeBrace = doc.rootEnd - 1;
      // A block comment that opens on this line and closes on a later one
      // means the line end is inside a comment, so it is not a safe place.
      const rest = tail.replace(/\/\*.*?\*\//g, '');
      const open = rest.indexOf('/*');
      const lineComment = rest.indexOf('//');
      const insideComment = open >= 0 && (lineComment < 0 || open < lineComment);
      if (lineEnd < 0 || closeBrace < lineEnd || insideComment) {
        out = `${text.slice(0, last.valueEnd)}${comma}${text.slice(last.valueEnd, afterValue)}${eol}${indent}${entry}${text.slice(afterValue)}`;
      } else {
        out = `${text.slice(0, last.valueEnd)}${comma}${text.slice(last.valueEnd, lineEnd)}${eol}${indent}${entry}${text.slice(lineEnd)}`;
      }
    }
  }

  // Never hand back a file that does not say exactly what was intended.
  const check = parseJsonc(out).value;
  const expected = { ...doc.value, [key]: value };
  if (!isDeepStrictEqual(check, expected)) {
    throw new JsoncError(`Internal error: editing "${key}" would have corrupted the settings file`);
  }
  return out;
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
