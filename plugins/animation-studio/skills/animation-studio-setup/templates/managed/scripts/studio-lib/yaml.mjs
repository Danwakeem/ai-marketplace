// Strict YAML subset for production manifests. Node built-ins only.
//
// Supported: block mappings and sequences, flow sequences and mappings ([a, b], {k: v},
// nested), single- and double-quoted strings, plain scalars, null/true/false, integers
// and decimals, literal (|) and folded (>) block scalars with optional '-' chomping,
// and comments. Anchors, aliases, tags, multi-document streams and complex keys are
// errors, so a manifest can never mean something different from what this reads.
// dumpYaml writes the same subset deterministically (key order preserved).

export class YamlError extends Error {}

function stripComment(raw) {
  let quote = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) {
        if (quote === "'" && raw[i + 1] === "'") i++;
        else quote = '';
      }
    } else if (c === '"' || c === "'") {
      // A quote only opens a string at the start of a scalar.
      const before = raw.slice(0, i).trimEnd();
      if (before === '' || /[:\-,[{]$/.test(before)) quote = c;
    } else if (c === '#' && (i === 0 || raw[i - 1] === ' ' || raw[i - 1] === '\t')) {
      return raw.slice(0, i);
    }
  }
  return raw;
}

function parseQuoted(s, no) {
  const q = s[0];
  let out = '';
  for (let i = 1; i < s.length; i++) {
    const c = s[i];
    if (q === "'" && c === "'") {
      if (s[i + 1] === "'") {
        out += "'";
        i++;
        continue;
      }
      return [out, s.slice(i + 1)];
    }
    if (q === '"' && c === '\\') {
      const n = s[++i];
      const map = { n: '\n', t: '\t', '"': '"', '\\': '\\', '/': '/', r: '\r', 0: '\0' };
      if (n === 'u') {
        const hex = s.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new YamlError(`line ${no}: bad \\u escape`);
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
        continue;
      }
      if (!(n in map)) throw new YamlError(`line ${no}: unsupported escape \\${n}`);
      out += map[n];
      continue;
    }
    if (q === '"' && c === '"') return [out, s.slice(i + 1)];
    out += c;
  }
  throw new YamlError(`line ${no}: unterminated string`);
}

const NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?([eE][-+]?\d+)?$/;

function plain(s, no) {
  if (s === '' || s === 'null' || s === '~') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (NUMBER.test(s)) return Number(s);
  if (/^[&*!%@`]/.test(s)) throw new YamlError(`line ${no}: unsupported YAML syntax (anchors, aliases, tags): ${s}`);
  if (/^(yes|no|on|off|y|n)$/i.test(s)) throw new YamlError(`line ${no}: ambiguous value '${s}': use true or false, or quote it`);
  if (/:\s/.test(s) || s.endsWith(':')) throw new YamlError(`line ${no}: quote values that contain ': '`);
  return s;
}

// Flow collections on one line: [a, {k: v}, "x"].
function parseFlow(src, no) {
  let i = 0;
  const ws = () => {
    while (i < src.length && src[i] === ' ') i++;
  };
  const value = (stops) => {
    ws();
    const c = src[i];
    if (c === '[') {
      i++;
      const out = [];
      ws();
      if (src[i] === ']') {
        i++;
        return out;
      }
      for (;;) {
        out.push(value(',]'));
        ws();
        if (src[i] === ',') {
          i++;
          ws();
          if (src[i] === ']') throw new YamlError(`line ${no}: trailing ',' in flow sequence`);
          continue;
        }
        if (src[i] === ']') {
          i++;
          return out;
        }
        throw new YamlError(`line ${no}: expected ',' or ']' in flow sequence`);
      }
    }
    if (c === '{') {
      i++;
      const out = {};
      ws();
      if (src[i] === '}') {
        i++;
        return out;
      }
      for (;;) {
        ws();
        let key;
        if (src[i] === '"' || src[i] === "'") {
          const [k, rest] = parseQuoted(src.slice(i), no);
          i = src.length - rest.length;
          key = k;
        } else {
          const m = /^[^,:{}[\]]+/.exec(src.slice(i));
          if (!m) throw new YamlError(`line ${no}: expected a key in flow mapping`);
          key = m[0].trim();
          i += m[0].length;
        }
        ws();
        if (src[i] !== ':') throw new YamlError(`line ${no}: expected ':' after '${key}' in flow mapping`);
        i++;
        if (Object.prototype.hasOwnProperty.call(out, key)) throw new YamlError(`line ${no}: duplicate key '${key}'`);
        out[key] = value(',}');
        ws();
        if (src[i] === ',') {
          i++;
          continue;
        }
        if (src[i] === '}') {
          i++;
          return out;
        }
        throw new YamlError(`line ${no}: expected ',' or '}' in flow mapping`);
      }
    }
    if (c === '"' || c === "'") {
      const [v, rest] = parseQuoted(src.slice(i), no);
      i = src.length - rest.length;
      return v;
    }
    let j = i;
    while (j < src.length && !stops.includes(src[j])) j++;
    const raw = src.slice(i, j).trim();
    i = j;
    if (/[[\]{}]/.test(raw)) throw new YamlError(`line ${no}: unbalanced flow collection`);
    return plain(raw, no);
  };
  const v = value('');
  ws();
  if (i !== src.length) throw new YamlError(`line ${no}: unexpected text after flow collection: ${src.slice(i)}`);
  return v;
}

export function parseScalar(s, no) {
  s = s.trim();
  if (s[0] === '"' || s[0] === "'") {
    const [v, rest] = parseQuoted(s, no);
    if (rest.trim() !== '') throw new YamlError(`line ${no}: unexpected text after string: ${rest.trim()}`);
    return v;
  }
  if (s[0] === '[' || s[0] === '{') return parseFlow(s, no);
  return plain(s, no);
}

function splitKey(text, no) {
  if (text[0] === '"' || text[0] === "'") {
    const [k, rest] = parseQuoted(text, no);
    if (rest[0] !== ':' || (rest.length > 1 && rest[1] !== ' ')) return null;
    return [k, rest.slice(1)];
  }
  if (text[0] === '[' || text[0] === '{') return null;
  const m = /^([^\s:#][^:]*?):( |$)/.exec(text);
  if (!m) return null;
  return [m[1], text.slice(m[1].length + 1)];
}

function lex(src) {
  const raw = src.replace(/^﻿/, '').split('\n').map((l) => l.replace(/\r$/, ''));
  return raw;
}

class Parser {
  constructor(src) {
    this.raw = lex(src);
    this.i = 0;
  }

  // Next significant line: {no, indent, text} without comments; skips blanks.
  peek() {
    while (this.i < this.raw.length) {
      const line = this.raw[this.i];
      if (/^\s*\t/.test(line) || /^ *\t/.test(line)) throw new YamlError(`line ${this.i + 1}: tabs are not allowed for indentation`);
      const text = stripComment(line).replace(/\s+$/, '');
      if (text.trim() === '') {
        this.i++;
        continue;
      }
      if (text === '---' && this.i === 0) {
        this.i++;
        continue;
      }
      if (text === '---' || text === '...') throw new YamlError(`line ${this.i + 1}: multiple documents are not supported`);
      const indent = text.length - text.trimStart().length;
      return { no: this.i + 1, indent, text: text.trimStart() };
    }
    return undefined;
  }

  block(indent) {
    const line = this.peek();
    if (!line || line.indent < indent) return null;
    if (line.text.startsWith('- ') || line.text === '-') return this.seq(line.indent);
    return this.map(line.indent);
  }

  // Block scalar after 'key: |' or '- |': consumes raw lines indented deeper than parent.
  blockScalar(header, parentIndent, no) {
    const m = /^([|>])([-+]?)$/.exec(header);
    if (!m) throw new YamlError(`line ${no}: unsupported block scalar header '${header}'`);
    const [, style, chomp] = m;
    const lines = [];
    let indent = -1;
    while (this.i < this.raw.length) {
      const line = this.raw[this.i];
      if (line.trim() === '') {
        lines.push('');
        this.i++;
        continue;
      }
      const ind = line.length - line.trimStart().length;
      if (ind <= parentIndent) break;
      if (/^\s*\t/.test(line)) throw new YamlError(`line ${this.i + 1}: tabs are not allowed for indentation`);
      if (indent === -1) indent = ind;
      if (ind < indent) throw new YamlError(`line ${this.i + 1}: block scalar line is less indented than the first line`);
      lines.push(line.slice(indent));
      this.i++;
    }
    // Trailing blank lines belong to chomping, not to the next node.
    let trailing = 0;
    while (lines.length && lines[lines.length - 1] === '') {
      lines.pop();
      trailing++;
    }
    let text;
    if (style === '|') text = lines.join('\n');
    else {
      text = '';
      lines.forEach((l, k) => {
        if (k === 0) text = l;
        else if (l === '') text += '\n';
        else if (lines[k - 1] === '' || /^\s/.test(l)) text += l;
        else text += ' ' + l;
      });
    }
    if (!lines.length) return '';
    if (chomp === '-') return text;
    if (chomp === '+') return text + '\n'.repeat(trailing + 1);
    return text + '\n';
  }

  value(rest, indent, no) {
    const v = rest.trim();
    if (/^[|>][-+]?$/.test(v)) {
      this.i++;
      return this.blockScalar(v, indent, no);
    }
    this.i++;
    return parseScalar(v, no);
  }

  seq(indent) {
    const out = [];
    for (let line = this.peek(); line && line.indent === indent; line = this.peek()) {
      if (!(line.text.startsWith('- ') || line.text === '-')) {
        if (splitKey(line.text, line.no)) break;
        throw new YamlError(`line ${line.no}: expected a '- ' sequence item`);
      }
      const rest = line.text.slice(1).trimStart();
      if (rest === '') {
        this.i++;
        out.push(this.block(indent + 1));
      } else if (splitKey(rest, line.no)) {
        // "- key: value" starts a mapping whose keys align after "- ".
        const inner = indent + (line.text.length - rest.length);
        this.overrideLine(inner, rest);
        out.push(this.map(inner));
      } else if (rest.startsWith('- ')) {
        throw new YamlError(`line ${line.no}: nested '- - ' sequences are not supported; use a flow list`);
      } else {
        out.push(this.value(rest, indent, line.no));
      }
    }
    const next = this.peek();
    if (next && next.indent > indent) throw new YamlError(`line ${next.no}: unexpected indentation`);
    return out;
  }

  // Re-read the current raw line as if it started at column `indent` with `text`.
  overrideLine(indent, text) {
    this.raw[this.i] = ' '.repeat(indent) + text;
  }

  map(indent) {
    const out = {};
    for (let line = this.peek(); line && line.indent === indent; line = this.peek()) {
      if (line.text.startsWith('- ')) break;
      const kv = splitKey(line.text, line.no);
      if (!kv) throw new YamlError(`line ${line.no}: expected 'key: value'`);
      const [key, value] = kv;
      if (Object.prototype.hasOwnProperty.call(out, key)) throw new YamlError(`line ${line.no}: duplicate key '${key}'`);
      if (value.trim() === '') {
        this.i++;
        const next = this.peek();
        if (next && (next.indent > indent || (next.indent === indent && (next.text.startsWith('- ') || next.text === '-')))) {
          out[key] = next.text.startsWith('- ') || next.text === '-' ? this.seq(next.indent) : this.block(next.indent);
        } else {
          out[key] = null;
        }
      } else {
        out[key] = this.value(value, indent, line.no);
      }
    }
    const next = this.peek();
    if (next && next.indent > indent) throw new YamlError(`line ${next.no}: unexpected indentation`);
    return out;
  }
}

export function parseYaml(src) {
  const p = new Parser(src);
  const first = p.peek();
  if (!first) return null;
  let v;
  if (first.text.startsWith('[') || first.text.startsWith('{') || (!splitKey(first.text, first.no) && !first.text.startsWith('-'))) {
    v = p.value(first.text, -1, first.no);
  } else v = p.block(first.indent);
  const left = p.peek();
  if (left) throw new YamlError(`line ${left.no}: unexpected content`);
  return v;
}

// --- writing ---------------------------------------------------------------

const SAFE = /^[A-Za-z0-9_./@()+-][A-Za-z0-9_ ./@()+,:'-]*$/;

function scalar(v, flow = false) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new YamlError(`cannot write non-finite number ${v}`);
    return String(v);
  }
  const s = String(v);
  if (flow && /[,[\]{}]/.test(s)) return JSON.stringify(s);
  if (
    SAFE.test(s) && !/\s$/.test(s) && !/: |:$| #/.test(s) && !/^-( |$)/.test(s)
    && !/^(true|false|null|~|yes|no|on|off|y|n)$/i.test(s) && !NUMBER.test(s)
    && !/^[-+.\d][\d:._+-]*$/.test(s) // 16:9, 1.5.0, 00:01: YAML 1.1 tools read some as numbers
  ) return s;
  return JSON.stringify(s);
}

function isScalarList(v) {
  return Array.isArray(v) && v.every((x) => x === null || typeof x !== 'object');
}

function key(k) {
  return /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(k) ? k : JSON.stringify(k);
}

function multiline(s, pad) {
  // Literal block for strings with newlines; '|-' when there is no trailing newline.
  const chomp = s.endsWith('\n') ? (s.endsWith('\n\n') ? null : '') : '-';
  if (chomp === null || /^\s/.test(s) || s.includes('\t')) return null;
  const body = (chomp === '' ? s.slice(0, -1) : s).split('\n').map((l) => (l === '' ? '' : pad + l)).join('\n');
  return `|${chomp}\n${body}`;
}

function emit(value, indent) {
  const pad = ' '.repeat(indent);
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    return value.map((v) => {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        if (!Object.keys(v).length) return `${pad}- {}`;
        const inner = emit(v, indent + 2);
        return `${pad}- ${inner.slice(indent + 2)}`;
      }
      if (Array.isArray(v)) {
        if (isScalarList(v)) return `${pad}- [${v.map((x) => scalar(x, true)).join(', ')}]`;
        throw new YamlError('nested block sequences are not supported');
      }
      if (typeof v === 'string' && v.includes('\n')) {
        const m = multiline(v, pad + '  ');
        if (m) return `${pad}- ${m}`;
      }
      return `${pad}- ${scalar(v)}`;
    }).join('\n');
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (!entries.length) return '{}';
    return entries.map(([k, v]) => {
      if (Array.isArray(v)) {
        if (!v.length) return `${pad}${key(k)}: []`;
        if (isScalarList(v) && v.join(', ').length < 72 && !v.some((x) => typeof x === 'string' && x.includes('\n'))) return `${pad}${key(k)}: [${v.map((x) => scalar(x, true)).join(', ')}]`;
        return `${pad}${key(k)}:\n${emit(v, indent + 2)}`;
      }
      if (v && typeof v === 'object') {
        if (!Object.keys(v).length) return `${pad}${key(k)}: {}`;
        return `${pad}${key(k)}:\n${emit(v, indent + 2)}`;
      }
      if (typeof v === 'string' && v.includes('\n')) {
        const m = multiline(v, pad + '  ');
        if (m) return `${pad}${key(k)}: ${m}`;
      }
      return `${pad}${key(k)}: ${scalar(v)}`;
    }).join('\n');
  }
  return scalar(value);
}

// dumpYaml: deterministic YAML that parseYaml reads back to the same value.
export function dumpYaml(value, header = '') {
  const body = emit(value, 0);
  return `${header ? header.split('\n').map((l) => `# ${l}`.trimEnd()).join('\n') + '\n' : ''}${body}\n`;
}
