// A small JSON-schema checker (zero dependencies) for the event schema: type, enum, const, required,
// properties, additionalProperties false, items, pattern, minimum, minLength, maxLength, oneOf and local $ref.
// Errors name the path and the rule, never the value (a value may be private).

const typeOk = (t, v) => {
  switch (t) {
    case 'string': return typeof v === 'string';
    case 'integer': return Number.isInteger(v);
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'boolean': return typeof v === 'boolean';
    case 'null': return v === null;
    case 'array': return Array.isArray(v);
    case 'object': return v !== null && typeof v === 'object' && !Array.isArray(v);
    default: return false;
  }
};

function resolve(root, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return null;
  let node = root;
  for (const part of ref.slice(2).split('/')) {
    if (node === null || typeof node !== 'object') return null;
    node = node[part];
  }
  return node === undefined ? null : node;
}

function check(schema, value, root, at, errors) {
  if (schema.$ref !== undefined) {
    const target = resolve(root, schema.$ref);
    if (!target) errors.push(`${at}: unknown reference`);
    else check(target, value, root, at, errors);
    return;
  }
  if (schema.oneOf) {
    let matches = 0;
    for (const s of schema.oneOf) {
      const sub = [];
      check(s, value, root, at, sub);
      if (sub.length === 0) matches += 1;
    }
    if (matches !== 1) errors.push(`${at}: matches ${matches} of the allowed forms, need exactly 1`);
    return;
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeOk(t, value))) {
      errors.push(`${at}: wrong type (want ${types.join(' or ')})`);
      return;
    }
  }
  if (schema.const !== undefined && value !== schema.const) errors.push(`${at}: not the allowed constant`);
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${at}: not one of the allowed values`);
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${at}: too short`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${at}: too long`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) errors.push(`${at}: does not match the allowed form`);
  }
  if (typeof value === 'number' && schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: below the minimum`);
  if (Array.isArray(value) && schema.items) value.forEach((v, i) => check(schema.items, v, root, `${at}[${i}]`, errors));
  if (typeOk('object', value)) {
    for (const k of schema.required || []) if (!Object.prototype.hasOwnProperty.call(value, k)) errors.push(`${at}.${k}: missing`);
    const props = schema.properties || {};
    for (const k of Object.keys(value)) {
      if (props[k]) check(props[k], value[k], root, `${at}.${k}`, errors);
      else if (schema.additionalProperties === false) errors.push(`${at}.${k}: not an allowed key`);
    }
  }
}

/** @returns {string[]} the problems found; empty when the value fits the schema */
export function validate(schema, value) {
  const errors = [];
  check(schema, value, schema, '$', errors);
  return errors;
}
