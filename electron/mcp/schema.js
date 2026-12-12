// Checks tool arguments against the JSON Schema subset the MyLecture tools
// declare: type, required, properties, additionalProperties: false, enum,
// minimum/maximum, minLength/maxLength, pattern, items, maxItems.
// -> list of human-readable problems (empty when the arguments are valid).
export function validateArgs(schema, value, at = "arguments") {
  const problems = [];
  check(schema || {}, value, at, problems);
  return problems;
}

function typeOf(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}

function matchesType(type, v) {
  const actual = typeOf(v);
  const types = Array.isArray(type) ? type : [type];
  return types.some((t) => t === actual || (t === "number" && actual === "integer"));
}

function check(schema, v, at, problems) {
  if (schema.type && !matchesType(schema.type, v)) {
    problems.push(`${at} must be ${Array.isArray(schema.type) ? schema.type.join(" or ") : schema.type}, got ${typeOf(v)}`);
    return;
  }
  if (schema.enum && !schema.enum.includes(v)) problems.push(`${at} must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`);
  if (typeof v === "number") {
    if (!Number.isFinite(v)) { problems.push(`${at} must be finite`); return; }
    if (schema.minimum != null && v < schema.minimum) problems.push(`${at} must be >= ${schema.minimum}`);
    if (schema.maximum != null && v > schema.maximum) problems.push(`${at} must be <= ${schema.maximum}`);
  }
  if (typeof v === "string") {
    if (schema.minLength != null && v.length < schema.minLength) problems.push(`${at} must not be empty`);
    if (schema.maxLength != null && v.length > schema.maxLength) problems.push(`${at} is too long (max ${schema.maxLength} characters)`);
    if (schema.pattern && !new RegExp(schema.pattern).test(v)) problems.push(`${at} has an invalid format`);
  }
  if (Array.isArray(v)) {
    if (schema.maxItems != null && v.length > schema.maxItems) problems.push(`${at} has too many items (max ${schema.maxItems})`);
    if (schema.minItems != null && v.length < schema.minItems) problems.push(`${at} needs at least ${schema.minItems} item(s)`);
    if (schema.items) v.forEach((item, i) => check(schema.items, item, `${at}[${i}]`, problems));
  }
  if (typeOf(v) === "object") {
    const props = schema.properties || {};
    for (const key of schema.required || []) if (v[key] === undefined) problems.push(`${at}.${key} is required`);
    for (const [key, val] of Object.entries(v)) {
      if (Object.hasOwn(props, key)) check(props[key], val, `${at}.${key}`, problems);
      else if (schema.additionalProperties === false) problems.push(`${at}.${key} is not a known argument`);
    }
  }
}
