import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { loadTeam, DefinitionError } from '../scripts/lib/definitions.ts';
import { PLUGIN, copyPlugin, edit, cleanup } from './helpers.ts';

after(cleanup);

test('the canonical team loads and validates', () => {
  const team = loadTeam(PLUGIN);
  assert.deepEqual(team.agents.map((a) => a.id), ['architect', 'executive', 'reviewer', 'worker']);
  const exec = team.agents.find((a) => a.id === 'executive')!;
  assert.equal(exec.mode, 'primary');
  assert.deepEqual(exec.delegates_to, ['architect', 'worker', 'reviewer', 'explorer']);
  const reviewer = team.agents.find((a) => a.id === 'reviewer')!;
  assert.equal(reviewer.model.family, 'reviewer');
  assert.equal(reviewer.ask_user, false);
  for (const a of team.agents) {
    assert.ok(a.budget.stop_when.length > 20, `${a.id} has a stopping condition`);
    assert.ok(a.harness.codex?.accept_prompt_only?.reason, `${a.id} explicitly accepts prompt-only rules in Codex`);
  }
  assert.equal(team.commands.length, 1);
});

function expectError(mutate: (dir: string) => void, re: RegExp) {
  const dir = copyPlugin();
  mutate(dir);
  assert.throws(() => loadTeam(dir), (e: Error) => e instanceof DefinitionError && re.test(e.message), re.source);
}

test('rejects invalid definitions with a file-specific message', () => {
  const def = (d: string, id = 'worker') => join(d, 'definitions', `${id}.md`);
  expectError((d) => edit(def(d), (s) => s.replace('ask_user: false', 'ask_user: maybe')), /worker\.md: frontmatter: 'ask_user' must be true or false/);
  expectError((d) => edit(def(d), (s) => s.replace('mode: subagent', 'mode: sidekick')), /'mode' must be one of primary, subagent/);
  expectError((d) => edit(def(d), (s) => s.replace('role:', 'rolee:')), /unknown field 'rolee'/);
  expectError((d) => edit(def(d), (s) => s.replace('id: worker', 'id: builder')), /must match the file name/);
  expectError((d) => edit(def(d), (s) => s.replace('effect: deny', 'effect: maybe')), /permissions\[0\]: 'effect' must be one of allow, deny, ask/);
  expectError((d) => edit(def(d), (s) => s.replace('action: edit', 'action: teleport')), /'action' must be one of/);
  expectError((d) => edit(def(d), (s) => s.replace('  stop_when:', '  max_steps: -3\n  stop_when:')), /max_steps/);
  expectError((d) => edit(def(d), (s) => s.replace('tier: balanced', 'tier: gpt-9')), /'tier' must be one of strong, balanced, fast/);
  expectError((d) => edit(def(d), (s) => s.replace(/---\n\nYou are[\s\S]*$/, '---\n')), /body .* is empty/);
  expectError((d) => edit(def(d, 'executive'), (s) => s.replace('[architect, worker, reviewer, explorer]', '[architect, ghost]')), /delegates_to 'ghost'/);
  expectError((d) => edit(def(d), (s) => s.replace('delegates_to: []', 'delegates_to: [reviewer]')), /subagents may not delegate/);
  expectError((d) => edit(def(d), (s) => s.replace('skills: [work-contract]', 'skills: [no-such-skill]')), /skill 'no-such-skill' does not exist/);
  expectError((d) => edit(def(d), (s) => s + '\nAsk {{agent:nobody}}.\n'), /unknown placeholder \{\{agent:nobody\}\}/);
  expectError((d) => edit(def(d), (s) => s.replace('  codex:\n', '  codex:\n    name: team-reviewer\n')), /codex name 'team-reviewer' is also used/);
  expectError((d) => edit(def(d), (s) => s.replace('  opencode:\n', '  opencode:\n    profile_sandbox: read-only\n')), /profile_sandbox applies to codex only/);
  expectError((d) => edit(def(d), (s) => s.replace('harness:', 'harness:\n  cursor:\n    name: x')), /unknown field 'cursor'/);
  expectError((d) => {
    writeFileSync(join(d, 'definitions', 'commands', 'resume.md'), '---\nid: resume\ndescription: x\nagent: nobody\nskill: work-contract\n---\nbody\n');
  }, /agent 'nobody' does not exist/);
  expectError((d) => unlinkSync(join(d, 'skills', 'work-contract', 'SKILL.md')), /skill 'work-contract' does not exist/);
});
