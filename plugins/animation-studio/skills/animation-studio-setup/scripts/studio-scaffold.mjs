#!/usr/bin/env node
// Scaffold an animation production into a git repository without ever overwriting or
// deleting a file it does not manage. Node 22+ built-ins only.
//
//   seed files     (production/*.yaml and *.md, AGENTS.md, .gitignore, ...) are created only
//                  when absent and then belong to the project;
//   managed files  (scripts/studio, scripts/studio-lib/*, production/schemas/*) are recorded
//                  with their sha256 in .animation-studio/managed.lock; --update replaces one
//                  only if it is unchanged since it was installed.
// Existing files are never modified: the report lists what to integrate by hand.
//
// Usage: studio-scaffold.mjs [--target DIR] [--title T] [--dry-run] [--update | --status]
// Exit codes: 0 ok, 1 conflicts (files left untouched), 2 usage error.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const TEMPLATES = join(HERE, '..', 'templates');
const LOCK = '.animation-studio/managed.lock';

const USAGE = `Usage: studio-scaffold.mjs [--target DIR] [--title TITLE] [--dry-run] [--update | --status]

  --target DIR   repository to set up (default: the current git repository)
  --title TITLE  the film's working title (default: the repository name)
  --dry-run      print what would happen; change nothing
  --update       also update managed files unchanged since they were installed
  --status       report the state of the managed files; change nothing

Report lines: create, keep (exists; left alone), unchanged, update, outdated, adopt,
conflict (left alone), missing, modified, integrate (manual step).`;

function fail(msg, code = 2) {
  process.stderr.write(`studio-scaffold: ${msg}\n`);
  process.exit(code);
}

function parse(argv) {
  const o = { target: null, title: null, dry: false, mode: 'install' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (!v || v.startsWith('--')) fail(`${a} needs a value`);
      return v;
    };
    if (a === '--target') o.target = val();
    else if (a === '--title') o.title = val();
    else if (a === '--dry-run') o.dry = true;
    else if (a === '--update' || a === '--status') {
      if (o.mode !== 'install') fail('--update and --status are exclusive');
      o.mode = a.slice(2);
    } else if (a === '-h' || a === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else fail(`unknown argument '${a}'\n${USAGE}`);
  }
  return o;
}

const sha = (b) => createHash('sha256').update(b).digest('hex');

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap((f) => {
    const p = join(dir, f);
    return lstatSync(p).isDirectory() ? walk(p) : [p];
  });
}

// dest: template path -> repository path ('dot-x' segments become '.x').
function dest(relPath) {
  return relPath.split('/').map((s) => (s.startsWith('dot-') ? `.${s.slice(4)}` : s)).join('/');
}

function main() {
  const o = parse(process.argv.slice(2));
  let root;
  try {
    root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: o.target ? resolve(o.target) : process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    fail(o.target ? `not a git repository: ${o.target} (run git init first)` : 'not inside a git repository (run git init first, or pass --target)');
  }
  const project = basename(root).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'film';
  const title = (o.title ?? basename(root)).replace(/["\\]/g, '');
  const today = new Date().toISOString().slice(0, 10);
  const render = (src) => {
    let text = readFileSync(src, 'utf8');
    text = text.replace(/^@@INCLUDE:([^@]+)@@$/gm, (_, f) => readFileSync(join(TEMPLATES, f), 'utf8').replace(/\n$/, ''));
    return Buffer.from(text.replaceAll('@@PROJECT@@', project).replaceAll('@@TITLE@@', title).replaceAll('@@DATE@@', today));
  };
  const lockPath = join(root, LOCK);
  const locked = new Map();
  if (existsSync(lockPath)) {
    for (const line of readFileSync(lockPath, 'utf8').split('\n')) {
      const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
      if (m) locked.set(m[2], m[1]);
    }
  }
  const next = new Map();
  const lines = [];
  let conflicts = 0;
  const report = (what, p, note = '') => lines.push(`${what.padEnd(10)} ${p}${note ? `  (${note})` : ''}`);
  const write = (p, content, exe) => {
    if (o.dry) return;
    const abs = join(root, p);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    if (exe) chmodSync(abs, 0o755);
  };
  const isScript = (buf) => buf.subarray(0, 2).toString() === '#!';

  for (const src of walk(join(TEMPLATES, 'seed'))) {
    const p = dest(relative(join(TEMPLATES, 'seed'), src));
    const abs = join(root, p);
    if (existsSync(abs) || isLink(abs)) {
      if (o.mode !== 'status') report('keep', p);
      continue;
    }
    if (o.mode === 'status') continue;
    const content = render(src);
    write(p, content, isScript(content));
    report('create', p);
  }

  for (const src of walk(join(TEMPLATES, 'managed'))) {
    const p = dest(relative(join(TEMPLATES, 'managed'), src));
    const abs = join(root, p);
    const content = render(src);
    const want = sha(content);
    const lock = locked.get(p);
    if (!existsSync(abs) && !isLink(abs)) {
      if (o.mode === 'status') {
        report('missing', p, lock ? '' : 'not installed');
        continue;
      }
      write(p, content, isScript(content));
      next.set(p, want);
      report('create', p);
      continue;
    }
    if (isLink(abs) || !lstatSync(abs).isFile()) {
      report('conflict', p, 'not a regular file; left alone');
      conflicts++;
      if (lock) next.set(p, lock);
      continue;
    }
    const have = sha(readFileSync(abs));
    if (!lock) {
      if (have === want) {
        if (o.mode === 'status') report('unmanaged', p, 'identical to the template');
        else {
          report('adopt', p);
          next.set(p, want);
        }
      } else {
        report('conflict', p, 'exists, not managed by the scaffold, differs from the template; left alone');
        conflicts++;
      }
      continue;
    }
    if (have !== lock) {
      if (have === want) {
        report(o.mode === 'status' ? 'ok' : 'unchanged', p);
        next.set(p, want);
      } else {
        report(o.mode === 'status' ? 'modified' : 'conflict', p, 'changed since it was installed; left alone');
        if (o.mode !== 'status') conflicts++;
        next.set(p, lock);
      }
      continue;
    }
    if (have === want) {
      report(o.mode === 'status' ? 'ok' : 'unchanged', p);
      next.set(p, want);
    } else if (o.mode === 'update') {
      write(p, content, isScript(content));
      report('update', p);
      next.set(p, want);
    } else {
      report('outdated', p, 'a newer template exists; run with --update');
      next.set(p, lock);
    }
  }
  for (const [p, h] of locked) {
    if (!next.has(p)) {
      next.set(p, h);
      report('retired', p, 'no longer a template; left alone');
    }
  }
  const text = `# sha256 and path of each file managed by the animation-studio scaffold. Do not edit.\n${[...next].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([p, h]) => `${h}  ${p}`).join('\n')}\n`;
  if (o.mode !== 'status' && !o.dry && (!existsSync(lockPath) || readFileSync(lockPath, 'utf8') !== text)) {
    mkdirSync(dirname(lockPath), { recursive: true });
    writeFileSync(lockPath, text);
  }

  // Integration hints for existing files the scaffold does not modify.
  const notes = [];
  const agents = join(root, 'AGENTS.md');
  if (existsSync(agents) && !readFileSync(agents, 'utf8').includes('## Animation studio')) notes.push(`AGENTS.md exists without the studio section: add ${join(TEMPLATES, 'snippets', 'agents-section.md')}, keeping every existing rule`);
  for (const f of ['CLAUDE.md', '.claude/CLAUDE.md']) {
    if (existsSync(join(root, f)) && !readFileSync(join(root, f), 'utf8').includes('@AGENTS.md')) notes.push(`${f} exists, so Claude Code does not read AGENTS.md: add a line '@AGENTS.md' to it`);
  }
  const gi = join(root, '.gitignore');
  if (existsSync(gi)) {
    const have = readFileSync(gi, 'utf8');
    for (const entry of ['.env', '.studio-cache/', 'production/**/*.mp4']) if (!have.split('\n').includes(entry)) notes.push(`.gitignore lacks '${entry}': append ${join(TEMPLATES, 'snippets', 'gitignore.txt')}`);
  }
  if (o.mode !== 'status') for (const n of [...new Set(notes)]) report('integrate', n);
  console.log(`studio-scaffold: ${root}${o.dry ? ' (dry run)' : ''}`);
  console.log(lines.join('\n'));
  if (conflicts) {
    process.stderr.write(`studio-scaffold: ${conflicts} conflict(s): those files were left untouched\n`);
    process.exit(1);
  }
  console.log('studio-scaffold: done');
}

function isLink(p) {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

main();
