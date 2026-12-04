import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYaml, splitFrontmatter, toYaml, YamlError } from '../scripts/lib/yaml.ts';

test('parses the subset used by definitions', () => {
  const v = parseYaml(`
id: worker   # trailing comment
list: [a, "b c", 'd''e']
empty: []
num: 120
flag: false
nothing:
nested:
  tier: strong
rules:
  - action: edit
    resource: "*AGENTS.md"
    effect: deny
  - action: shell
    resource: "git push * --force*"
    effect: deny
plain:
  - one
  - two
quoted: "a # not a comment"
`);
  assert.deepEqual(v, {
    id: 'worker',
    list: ['a', 'b c', "d'e"],
    empty: [],
    num: 120,
    flag: false,
    nothing: null,
    nested: { tier: 'strong' },
    rules: [
      { action: 'edit', resource: '*AGENTS.md', effect: 'deny' },
      { action: 'shell', resource: 'git push * --force*', effect: 'deny' },
    ],
    plain: ['one', 'two'],
    quoted: 'a # not a comment',
  });
});

test('rejects YAML it does not support instead of guessing', () => {
  for (const [src, msg] of [
    ['a: {b: 1}', /unsupported/],
    ['a: &x 1', /unsupported/],
    ['a: |\n  text', /unsupported/],
    ['a: b: c', /quote values/],
    ['a: 1\na: 2', /duplicate key/],
    ['a:\n\t- x', /tabs/],
    ['a: "open', /unterminated/],
    ['a: [x, [y]]', /nested flow/],
    ['a: [x,]', /trailing/],
    ['a: 1\n  b: 2', /unexpected indentation/],
  ] as const) {
    assert.throws(() => parseYaml(src), (e: Error) => e instanceof YamlError && msg.test(e.message), src);
  }
});

test('frontmatter must be present and closed', () => {
  assert.deepEqual(splitFrontmatter('---\na: 1\n---\nbody\n'), { yaml: 'a: 1', body: 'body\n' });
  assert.throws(() => splitFrontmatter('no frontmatter'), YamlError);
  assert.throws(() => splitFrontmatter('---\na: 1\nbody'), YamlError);
});

test('toYaml round-trips through parseYaml', () => {
  const v = {
    description: 'Has: a colon, "quotes" and # hash',
    mode: 'subagent',
    steps: 100,
    flag: true,
    permissions: [{ action: 'edit', resource: '*', effect: 'deny' }],
    tricky: ['true', '123', 'null', ' lead', 'trail '],
  };
  assert.deepEqual(parseYaml(toYaml(v)), v);
});
