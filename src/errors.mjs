export class AgentError extends Error {
  constructor(code, message, status = 400, details) {
    super(message); this.name = 'AgentError'; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export function requireThat(condition, code, message, status = 400) {
  if (!condition) throw new AgentError(code, message, status);
}
export function object(value, name = 'body') {
  requireThat(value && typeof value === 'object' && !Array.isArray(value), 'INVALID_INPUT', `${name} must be an object.`);
  return value;
}
export function onlyKeys(value, keys, name = 'body') {
  object(value, name);
  for (const key of Object.keys(value)) requireThat(keys.includes(key), 'INVALID_FIELD', `Unsupported ${name} field: ${key}`);
  return value;
}
export function safeText(value, name, max = 256, empty = false) {
  requireThat(typeof value === 'string' && (empty || value.trim().length) && Buffer.byteLength(value) <= max && !/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(value.replaceAll('\n', ' ')), 'INVALID_INPUT', `${name} must be valid text of at most ${max} UTF-8 bytes.`);
  return value.trim();
}
