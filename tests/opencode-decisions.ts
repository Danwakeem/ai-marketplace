#!/usr/bin/env node
// Opt-in: ask a real OpenCode what installed engineering-team agents may run.
//
//   node tests/opencode-decisions.ts [SCRATCH_DIR]
//
// For each identity setting in tests/identity-cases.ts, installs the team at project scope into a
// scratch git repository, starts `opencode serve` with a throwaway HOME and XDG directories (so no
// real configuration, sign-in or session is read or changed), and asks its permission API for a
// decision on every case. No model is called and no command is run. Then checks project layers
// (.engineering-team/agents/<agent>.md): their rules come last and win, and their model applies.
// Then checks what the setup skill says about OpenCode policies, after they have loaded, and the
// project-wide rules that skill github-agent-identity tells a project to add.
// Then shows that a global
// install cannot follow a project's config, and that a project install on top of it does.
// Needs `opencode` on PATH. Not part of scripts/check, because CI has no OpenCode.

import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { run } from '../scripts/install-agents.ts';
import { CASES, CONFIG, type Setting } from './identity-cases.ts';

const PASS = `scratch-only-${process.pid}`;

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => ok(port));
    }).on('error', fail);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Server {
  proc: ChildProcess;
  base: string;
  constructor(home: string, project: string, port: number) {
    this.base = `http://127.0.0.1:${port}`;
    const env = {
      PATH: process.env.PATH!, HOME: home, TMPDIR: join(home, 'tmp'), OPENCODE_PASSWORD: PASS,
      XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local/share'),
      XDG_CACHE_HOME: join(home, '.cache'), XDG_STATE_HOME: join(home, '.local/state'),
    };
    mkdirSync(env.TMPDIR, { recursive: true });
    this.proc = spawn('opencode', ['serve', '--hostname', '127.0.0.1', '--port', String(port)], { cwd: project, env, stdio: 'ignore' });
  }
  async api(method: string, path: string, body?: object) {
    const r = await fetch(this.base + path, {
      method,
      headers: { authorization: `Basic ${Buffer.from(`opencode:${PASS}`).toString('base64')}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return r.json() as Promise<{ data: any }>;
  }
  async ready(agent: string) {
    for (let i = 0; i < 300; i++) {
      try {
        const agents = await this.api('GET', '/api/agent');
        if (agents.data?.some((a: { id: string }) => a.id === agent)) return;
      } catch {
        // not listening yet
      }
      await sleep(200);
    }
    throw new Error(`opencode did not load agent '${agent}'`);
  }
  // Policies load last, and OpenCode answers before they have (R-0006): wait for the policy plugin.
  async policiesReady() {
    for (let i = 0; i < 300; i++) {
      const plugins = await this.api('GET', '/api/plugin');
      if (plugins.data?.some((x: { id: string; state?: { status?: string } }) => x.id === 'opencode.config.policy' && x.state?.status === 'active')) return;
      await sleep(200);
    }
    throw new Error('opencode did not load its policies');
  }
  async decide(agent: string, command: string, action = 'shell'): Promise<string> {
    const session = (await this.api('POST', '/api/session', { agent })).data.id;
    const r = await this.api('POST', `/api/session/${session}/permission`, { agent, action, resources: [command] });
    return r.data?.effect ?? `error: ${JSON.stringify(r)}`;
  }
  async stop() {
    this.proc.kill();
    await new Promise((r) => this.proc.once('exit', r));
  }
}

function project(dir: string, config: string | null): string {
  const p = join(dir, 'project');
  mkdirSync(join(p, '.engineering-team'), { recursive: true });
  execFileSync('git', ['init', '-q', p]);
  if (config !== null) writeFileSync(join(p, '.engineering-team', 'config'), config);
  return p;
}

function install(home: string, args: string[], cwd: string) {
  const r = run(['install', '--harness', 'opencode', ...args], { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), PATH: '/usr/bin:/bin' }, cwd);
  if (r.code !== 0) throw new Error(r.out.join('\n'));
}

async function main() {
  const scratch = realpathSync(process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), 'et-opencode-')));
  console.log(`${execFileSync('opencode', ['--version'], { encoding: 'utf8' }).trim()}; scratch: ${scratch}`);
  let failed = 0;
  const check = (label: string, got: string, want: string) => {
    if (got !== want) failed++;
    console.log(`${got === want ? 'ok  ' : 'FAIL'} ${got.padEnd(6)} ${label}${got === want ? '' : ` (want ${want})`}`);
  };

  for (const setting of ['wrappers', 'raw', 'none'] as Setting[]) {
    const dir = mkdtempSync(join(scratch, `${setting}-`));
    const home = join(dir, 'home');
    mkdirSync(home);
    const p = project(dir, CONFIG[setting]);
    install(home, ['--scope', 'project'], p);
    console.log(`\n== project install, ${setting === 'none' ? 'no .engineering-team/config' : `config: ${CONFIG[setting]!.trim().replace('\n', ', ')}`} ==`);
    const server = new Server(home, p, await freePort());
    try {
      await server.ready('reviewer');
      for (const c of CASES.filter((x) => x.setting === setting)) check(`${c.agent.padEnd(9)} ${c.command}`, await server.decide(c.agent, c.command), c.want);
    } finally {
      await server.stop();
    }
  }

  {
    const dir = mkdtempSync(join(scratch, 'layer-'));
    const home = join(dir, 'home');
    mkdirSync(home);
    const p = project(dir, CONFIG.wrappers);
    mkdirSync(join(p, '.engineering-team', 'agents'));
    writeFileSync(join(p, '.engineering-team', 'agents', 'reviewer.md'), '---\nmodel:\n  opencode: example/layer-model\npermissions:\n  - action: shell\n    resource: "{{gh}} pr comment *"\n    effect: deny\n---\nReport in verification.md only.\n');
    writeFileSync(join(p, '.engineering-team', 'agents', 'architect.md'), '---\npermissions:\n  - action: edit\n    resource: "*src/prototype/*"\n    effect: allow\nopencode_permissions:\n  - action: notion_*\n    resource: "*"\n    effect: deny\n---\n');
    install(home, ['--scope', 'project'], p);
    console.log('\n== project layers: rules applied last, model, OpenCode-only rules ==');
    const server = new Server(home, p, await freePort());
    try {
      await server.ready('reviewer');
      const reviewer = (await server.api('GET', '/api/agent')).data.find((a: { id: string }) => a.id === 'reviewer');
      check('reviewer  model', `${reviewer?.model?.providerID}/${reviewer?.model?.id}`, 'example/layer-model');
      const prompt = String(reviewer?.prompt ?? reviewer?.system ?? '');
      check('reviewer  prompt: shared text, then "This project", then Boundaries', /independent reviewer[\s\S]*## This project\n\nReport in verification\.md only\.[\s\S]*## Boundaries/.test(prompt) ? 'yes' : 'no', 'yes');
      for (const [agent, action, resource, want] of [
        ['reviewer', 'shell', 'scripts/agent-gh pr comment 1 --body x', 'deny'],
        ['reviewer', 'shell', 'scripts/agent-gh pr view 1', 'allow'],
        ['reviewer', 'shell', 'gh pr view 1', 'deny'],
        ['architect', 'edit', 'src/prototype/x.ts', 'allow'],
        ['architect', 'edit', 'scripts/work-check', 'deny'],
        ['architect', 'edit', 'experiments/T-0001/bench.sh', 'allow'],
        ['architect', 'edit', 'src/app.ts', 'deny'],
        ['architect', 'notion_notion-search', '*', 'deny'],
        ['worker', 'notion_notion-search', '*', 'allow'],
      ]) check(`${agent.padEnd(9)} ${action} ${resource}`, await server.decide(agent, resource, action), want);
    } finally {
      await server.stop();
    }
  }

  // A global install, in a project with wrappers and a project-wide deny of raw gh.
  const dir = mkdtempSync(join(scratch, 'global-'));
  const home = join(dir, 'home');
  mkdirSync(home);
  const p = project(dir, CONFIG.wrappers);
  writeFileSync(join(p, 'opencode.jsonc'), JSON.stringify({ permissions: [{ action: 'shell', resource: 'gh *', effect: 'deny' }] }));
  install(home, [], home);
  const probe = 'gh pr comment 1 --body x';
  for (const [label, want] of [['global install only: the agent allow beats the project deny', 'allow'], ['plus a project install', 'deny']] as const) {
    if (want === 'deny') install(home, ['--scope', 'project'], p);
    console.log(`\n== ${label} ==`);
    const server = new Server(home, p, await freePort());
    try {
      await server.ready('reviewer');
      check(`reviewer  ${probe}`, await server.decide('reviewer', probe), want);
    } finally {
      await server.stop();
    }
  }

  // Policies, as the setup skill recommends them: with only a global install, in a project with wrappers.
  {
    const dir = mkdtempSync(join(scratch, 'policies-'));
    const home = join(dir, 'home');
    mkdirSync(home);
    const p = project(dir, CONFIG.wrappers);
    const policy = (resource: string) => ({ action: 'tool.use', resource, effect: 'deny' });
    writeFileSync(join(p, 'opencode.jsonc'), JSON.stringify({
      permissions: [{ action: 'shell', resource: 'gh *', effect: 'deny' }],
      policies: [policy('shell:gh *'), policy('read:~/tilde/*'), policy('read:{env:HOME}/home/*'), policy('shell:*--admin*')],
    }));
    install(home, [], home);
    console.log('\n== policies, once loaded, with only a global install ==');
    const server = new Server(home, p, await freePort());
    try {
      await server.ready('reviewer');
      await server.policiesReady();
      for (const [label, agent, action, resource, want] of [
        ['a policy deny beats the agent allow', 'reviewer', 'shell', 'gh pr comment 1 --body x', 'deny'],
        ['~ is not expanded: matches nothing', 'reviewer', 'read', join(home, 'tilde', 'key'), 'allow'],
        ['{env:HOME} is', 'reviewer', 'read', join(home, 'home', 'key'), 'deny'],
        ['a wildcard-first shell policy blocks a comment body', 'reviewer', 'shell', 'scripts/agent-gh pr comment 1 --body "never use --admin"', 'deny'],
      ]) check(`${agent.padEnd(9)} ${resource}  (${label})`, await server.decide(agent, resource, action), want);
    } finally {
      await server.stop();
    }
  }

  // github-agent-identity's example rules, as a project's opencode.jsonc permissions.
  {
    const dir = mkdtempSync(join(scratch, 'identity-example-'));
    const home = join(dir, 'home');
    mkdirSync(home);
    const p = project(dir, CONFIG.wrappers);
    const example = readFileSync(new URL('../plugins/github-agent-identity/skills/github-agent-identity/references/opencode-permissions.jsonc', import.meta.url), 'utf8');
    const permissions = JSON.parse(example.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n').replaceAll('CONFIG_NAME', 'example-app'));
    writeFileSync(join(p, 'opencode.jsonc'), JSON.stringify({ permissions }));
    install(home, ['--scope', 'project'], p);
    console.log("\n== github-agent-identity's example rules in opencode.jsonc ==");
    const server = new Server(home, p, await freePort());
    try {
      await server.ready('reviewer');
      for (const [agent, command, want] of [
        ['build', 'git merge-base --is-ancestor a b', 'allow'],
        ['build', 'git merge origin/main', 'deny'],
        ['build', 'cat ~/.config/example-app/github-app.pem', 'deny'],
        ['build', 'openssl rsa -in /elsewhere/github-app.pem', 'deny'],
        ['build', 'scripts/agent-gh pr view 1', 'allow'],
        ['build', './scripts/agent-git push -u origin t-0001-x', 'allow'],
        ['build', 'gh pr merge 1 --body "use scripts/agent-gh pr view"', 'deny'],
        ['build', 'git commit -m "scripts/agent-git commit"', 'deny'],
        ['build', 'scripts/agent-gh pr merge 1 --admin', 'deny'],
        ['worker', 'git merge-base HEAD origin/main', 'allow'],
        ['worker', 'scripts/agent-git commit -m x', 'allow'],
      ]) check(`${agent.padEnd(9)} ${command}`, await server.decide(agent, command), want);
    } finally {
      await server.stop();
    }
  }

  console.log(`\n${failed ? `FAIL: ${failed} decision(s) differ` : 'all decisions as expected'}`);
  return failed ? 1 : 0;
}

main().then((code) => process.exit(code), (e) => {
  console.error(e);
  process.exit(2);
});
