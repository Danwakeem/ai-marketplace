// A small JSON Schema (draft 2020-12 subset) validator for production manifests.
// Supported keywords: type, enum, const, properties, required, additionalProperties,
// patternProperties, items, minItems, maxItems, uniqueItems, minimum, maximum,
// exclusiveMinimum, minLength, maxLength, pattern, oneOf, anyOf, $ref (local #/$defs/...),
// description/title/$id/$schema/default/examples (ignored). Any other keyword is an
// error in the schema itself, so a schema never silently checks less than it says.

const KNOWN = new Set([
  'type', 'enum', 'const', 'properties', 'required', 'additionalProperties', 'patternProperties', 'items',
  'minItems', 'maxItems', 'uniqueItems', 'minimum', 'maximum', 'exclusiveMinimum', 'minLength', 'maxLength',
  'pattern', 'oneOf', 'anyOf', '$ref', '$defs', 'description', 'title', '$id', '$schema', 'default', 'examples', '$comment',
]);

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

function typeMatches(t, v) {
  const actual = typeOf(v);
  if (t === 'number') return actual === 'number' || actual === 'integer';
  return t === actual;
}

function resolve(root, ref) {
  if (!ref.startsWith('#/')) throw new Error(`schema ${root.$id ?? ''}: only local $ref is supported (${ref})`);
  let node = root;
  for (const part of ref.slice(2).split('/')) {
    node = node?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
    if (node === undefined) throw new Error(`schema ${root.$id ?? ''}: unresolved $ref ${ref}`);
  }
  return node;
}

function show(v) {
  const s = JSON.stringify(v);
  return s && s.length > 60 ? s.slice(0, 57) + '...' : s;
}

// validate: returns a list of "path: problem" strings (empty when valid).
export function validate(schema, value, root = schema, path = '') {
  const errors = [];
  const at = path || '(root)';
  for (const k of Object.keys(schema)) if (!KNOWN.has(k)) throw new Error(`schema ${root.$id ?? ''}: unsupported keyword '${k}' at ${at}`);
  if (schema.$ref) return validate(resolve(root, schema.$ref), value, root, path);
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeMatches(t, value))) {
      return [`${at}: expected ${types.join(' or ')}, got ${typeOf(value)}${value === null ? '' : ` ${show(value)}`}`];
    }
  }
  if (schema.const !== undefined && JSON.stringify(schema.const) !== JSON.stringify(value)) errors.push(`${at}: must be ${show(schema.const)}`);
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) {
    errors.push(`${at}: ${show(value)} is not one of ${schema.enum.map(show).join(', ')}`);
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${at}: shorter than ${schema.minLength} characters`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${at}: longer than ${schema.maxLength} characters`);
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) errors.push(`${at}: ${show(value)} does not match ${schema.pattern}`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: ${value} is less than ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: ${value} is more than ${schema.maximum}`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) errors.push(`${at}: ${value} must be more than ${schema.exclusiveMinimum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: needs at least ${schema.minItems} item(s)`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${at}: allows at most ${schema.maxItems} item(s)`);
    if (schema.uniqueItems) {
      const seen = new Set();
      for (const v of value) {
        const k = JSON.stringify(v);
        if (seen.has(k)) errors.push(`${at}: duplicate item ${show(v)}`);
        seen.add(k);
      }
    }
    if (schema.items) value.forEach((v, i) => errors.push(...validate(schema.items, v, root, `${path}[${i}]`)));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const r of schema.required ?? []) if (!(r in value)) errors.push(`${at}: '${r}' is required`);
    const props = schema.properties ?? {};
    for (const [k, v] of Object.entries(value)) {
      const sub = path ? `${path}.${k}` : k;
      if (props[k]) {
        errors.push(...validate(props[k], v, root, sub));
        continue;
      }
      const pp = Object.entries(schema.patternProperties ?? {}).find(([re]) => new RegExp(re, 'u').test(k));
      if (pp) {
        errors.push(...validate(pp[1], v, root, sub));
        continue;
      }
      if (schema.additionalProperties === false) errors.push(`${at}: unknown field '${k}'`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        errors.push(...validate(schema.additionalProperties, v, root, sub));
      }
    }
  }
  if (schema.oneOf) {
    const results = schema.oneOf.map((s) => validate(s, value, root, path));
    const ok = results.filter((r) => !r.length).length;
    if (ok !== 1) {
      if (ok === 0) {
        const best = results.reduce((a, b) => (b.length < a.length ? b : a));
        errors.push(...best);
      } else errors.push(`${at}: matches more than one alternative`);
    }
  }
  if (schema.anyOf) {
    const results = schema.anyOf.map((s) => validate(s, value, root, path));
    if (!results.some((r) => !r.length)) errors.push(...results.reduce((a, b) => (b.length < a.length ? b : a)));
  }
  return errors;
}
