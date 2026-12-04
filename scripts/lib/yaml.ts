// A strict parser for the YAML subset used in agent and skill frontmatter.
// Supported: block mappings, block sequences (of scalars or mappings), flow
// sequences of scalars ([a, "b"]), single- and double-quoted strings, plain
// scalars, null/true/false/integers, and comments. Anything else is an error,
// so a definition can never mean something different from what this reads.

export type Yaml = null | boolean | number | string | Yaml[] | { [key: string]: Yaml };

export class YamlError extends Error {}

interface Line {
  no: number; // 1-based line number in the frontmatter
  indent: number;
  text: string; // without indentation and trailing comment
}

function stripComment(raw: string): string {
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
      quote = c;
    } else if (c === '#' && (i === 0 || raw[i - 1] === ' ' || raw[i - 1] === '\t')) {
      return raw.slice(0, i);
    }
  }
  return raw;
}

function lex(src: string): Line[] {
  const lines: Line[] = [];
  src.split('\n').forEach((raw, i) => {
    const line = raw.replace(/\r$/, '');
    if (/^\s*\t/.test(line)) throw new YamlError(`line ${i + 1}: tabs are not allowed for indentation`);
    const text = stripComment(line).replace(/\s+$/, '');
    if (text.trim() === '') return;
    const indent = text.length - text.trimStart().length;
    lines.push({ no: i + 1, indent, text: text.trimStart() });
  });
  return lines;
}

function parseQuoted(s: string, no: number): [string, string] {
  const q = s[0];
  let out = '';
  let i = 1;
  for (; i < s.length; i++) {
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
      const map: Record<string, string> = { n: '\n', t: '\t', '"': '"', '\\': '\\', '/': '/' };
      if (!(n in map)) throw new YamlError(`line ${no}: unsupported escape \\${n}`);
      out += map[n];
      continue;
    }
    if (q === '"' && c === '"') return [out, s.slice(i + 1)];
    out += c;
  }
  throw new YamlError(`line ${no}: unterminated string`);
}

export function parseScalar(s: string, no: number): Yaml {
  s = s.trim();
  if (s === '') return null;
  if (s[0] === '"' || s[0] === "'") {
    const [v, rest] = parseQuoted(s, no);
    if (rest.trim() !== '') throw new YamlError(`line ${no}: unexpected text after string: ${rest.trim()}`);
    return v;
  }
  if (s[0] === '[') return parseFlow(s, no);
  if (/^[{&*!|>%@`]/.test(s)) throw new YamlError(`line ${no}: unsupported YAML syntax: ${s}`);
  if (s === 'null' || s === '~') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d+$/.test(s)) return Number(s);
  if (/:\s/.test(s) || s.endsWith(':')) throw new YamlError(`line ${no}: quote values that contain ': '`);
  return s;
}

function parseFlow(s: string, no: number): Yaml[] {
  if (!s.endsWith(']')) throw new YamlError(`line ${no}: unterminated flow sequence`);
  const body = s.slice(1, -1).trim();
  if (body === '') return [];
  const items: Yaml[] = [];
  let rest = body;
  while (rest.length) {
    rest = rest.trimStart();
    let item: Yaml;
    if (rest[0] === '"' || rest[0] === "'") {
      const [v, r] = parseQuoted(rest, no);
      item = v;
      rest = r.trimStart();
    } else {
      const end = rest.indexOf(',');
      const raw = end === -1 ? rest : rest.slice(0, end);
      if (/[[\]{}]/.test(raw)) throw new YamlError(`line ${no}: nested flow collections are not supported`);
      item = parseScalar(raw, no);
      rest = end === -1 ? '' : rest.slice(end);
    }
    items.push(item);
    if (rest === '') break;
    if (rest[0] !== ',') throw new YamlError(`line ${no}: expected ',' in flow sequence`);
    rest = rest.slice(1);
    if (rest.trim() === '') throw new YamlError(`line ${no}: trailing ',' in flow sequence`);
  }
  return items;
}

// Split "key: value" at the first ': ' (or a trailing ':') outside quotes.
function splitKey(text: string, no: number): [string, string] | null {
  if (text[0] === '"' || text[0] === "'") {
    const [k, rest] = parseQuoted(text, no);
    if (rest[0] !== ':') return null;
    return [k, rest.slice(1)];
  }
  const m = /^([^\s:][^:]*?):(\s|$)/.exec(text);
  if (!m) return null;
  return [m[1], text.slice(m[0].length - (m[2] ? 1 : 0))];
}

class Parser {
  i = 0;
  lines: Line[];
  constructor(lines: Line[]) {
    this.lines = lines;
  }

  peek(): Line | undefined {
    return this.lines[this.i];
  }

  block(indent: number): Yaml {
    const line = this.peek();
    if (!line || line.indent < indent) return null;
    if (line.text.startsWith('- ') || line.text === '-') return this.seq(line.indent);
    return this.map(line.indent);
  }

  seq(indent: number): Yaml[] {
    const out: Yaml[] = [];
    for (let line = this.peek(); line && line.indent === indent; line = this.peek()) {
      if (!(line.text.startsWith('- ') || line.text === '-')) {
        throw new YamlError(`line ${line.no}: expected a '- ' sequence item`);
      }
      const rest = line.text.slice(1).trimStart();
      if (rest === '') {
        this.i++;
        out.push(this.block(indent + 1));
      } else if (splitKey(rest, line.no) && !rest.startsWith('[')) {
        // "- key: value" starts a mapping whose keys align after "- ".
        const inner = indent + (line.text.length - rest.length);
        this.lines[this.i] = { no: line.no, indent: inner, text: rest };
        out.push(this.map(inner));
      } else {
        this.i++;
        out.push(parseScalar(rest, line.no));
      }
    }
    const next = this.peek();
    if (next && next.indent > indent) throw new YamlError(`line ${next.no}: unexpected indentation`);
    return out;
  }

  map(indent: number): { [key: string]: Yaml } {
    const out: { [key: string]: Yaml } = {};
    for (let line = this.peek(); line && line.indent === indent; line = this.peek()) {
      if (line.text.startsWith('- ')) break;
      const kv = splitKey(line.text, line.no);
      if (!kv) throw new YamlError(`line ${line.no}: expected 'key: value'`);
      const [key, value] = kv;
      if (Object.prototype.hasOwnProperty.call(out, key)) throw new YamlError(`line ${line.no}: duplicate key '${key}'`);
      this.i++;
      if (value.trim() === '') {
        const next = this.peek();
        if (next && (next.indent > indent || (next.indent === indent && next.text.startsWith('- ')))) {
          out[key] = next.text.startsWith('- ') ? this.seq(next.indent) : this.block(next.indent);
        } else {
          out[key] = null;
        }
      } else {
        out[key] = parseScalar(value, line.no);
      }
    }
    const next = this.peek();
    if (next && next.indent > indent) throw new YamlError(`line ${next.no}: unexpected indentation`);
    return out;
  }
}

export function parseYaml(src: string): Yaml {
  const lines = lex(src);
  if (!lines.length) return null;
  const p = new Parser(lines);
  const v = p.block(lines[0].indent);
  const left = p.peek();
  if (left) throw new YamlError(`line ${left.no}: unexpected content`);
  return v;
}

// splitFrontmatter: "---\n<yaml>\n---\n<body>" -> [yaml, body]. Throws if absent.
export function splitFrontmatter(text: string): { yaml: string; body: string } {
  const src = text.replace(/^﻿/, '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(src);
  if (!m) throw new YamlError('missing frontmatter block delimited by --- lines');
  return { yaml: m[1], body: src.slice(m[0].length) };
}

// Serialize a plain value as YAML (used for generated frontmatter). Strings
// are always double-quoted when they could be misread.
export function toYaml(value: Yaml, indent = 0): string {
  const pad = ' '.repeat(indent);
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    return value
      .map((v) => {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          const inner = toYaml(v, indent + 2).replace(/^\s+/, '');
          return `${pad}- ${inner}`;
        }
        return `${pad}- ${scalar(v)}`;
      })
      .join('\n');
  }
  if (value && typeof value === 'object') {
    return Object.entries(value)
      .map(([k, v]) => {
        if (Array.isArray(v) && v.length) return `${pad}${k}:\n${toYaml(v, indent + 2)}`;
        if (v && typeof v === 'object' && !Array.isArray(v)) return `${pad}${k}:\n${toYaml(v, indent + 2)}`;
        return `${pad}${k}: ${Array.isArray(v) ? '[]' : scalar(v)}`;
      })
      .join('\n');
  }
  return scalar(value);
}

function scalar(v: Yaml): string {
  if (v === null) return 'null';
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  const s = String(v);
  if (/^[A-Za-z0-9_./@-][A-Za-z0-9_ ./@()-]*$/.test(s) && !/^(true|false|null|~|-?\d+)$/.test(s) && !/\s$/.test(s)) {
    return s;
  }
  return JSON.stringify(s);
}
