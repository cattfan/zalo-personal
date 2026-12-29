// Kiểm tra đối số công cụ theo một phần nhỏ của JSON Schema, đủ cho các inputSchema của máy chủ này. Không cần gói nào thêm.

export interface JsonSchema {
  type?: 'object' | 'string' | 'integer' | 'number' | 'boolean' | 'array';
  title?: string;
  description?: string;
  properties?: Readonly<Record<string, JsonSchema>>;
  required?: readonly string[];
  additionalProperties?: boolean;
  enum?: readonly (string | number | boolean)[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  default?: unknown;
}

const MAX_PROBLEMS = 10;
const compiled = new Map<string, RegExp>();
const regexOf = (pattern: string): RegExp => {
  let re = compiled.get(pattern);
  if (re === undefined) {
    re = new RegExp(pattern, 'u');
    compiled.set(pattern, re);
  }
  return re;
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Tên trường lạ do client gửi: cắt ngắn và bỏ ký tự điều khiển trước khi đưa vào câu báo lỗi. */
const keyName = (k: string): string => {
  const clean = k.replace(/[^\x20-\x7E]/g, '?');
  return clean.length > 40 ? `${clean.slice(0, 40)}…` : clean;
};

function typeProblem(schema: JsonSchema, value: unknown): string | undefined {
  switch (schema.type) {
    case 'object': return isObject(value) ? undefined : 'must be an object';
    case 'array': return Array.isArray(value) ? undefined : 'must be an array';
    case 'string': return typeof value === 'string' ? undefined : 'must be a string';
    case 'integer': return typeof value === 'number' && Number.isSafeInteger(value) ? undefined : 'must be an integer';
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? undefined : 'must be a number';
    case 'boolean': return typeof value === 'boolean' ? undefined : 'must be true or false';
    default: return undefined;
  }
}

/** Danh sách lỗi (rỗng là hợp lệ). Câu lỗi chỉ nêu đường dẫn và ràng buộc, không nhắc lại giá trị đã gửi. */
export function validate(schema: JsonSchema, value: unknown, path = 'arguments', out: string[] = []): string[] {
  if (out.length >= MAX_PROBLEMS) return out;
  const wrongType = typeProblem(schema, value);
  if (wrongType !== undefined) {
    out.push(`${path} ${wrongType}`);
    return out;
  }
  if (schema.enum !== undefined && !schema.enum.some((x) => x === value)) {
    const shown = schema.enum.slice(0, 12).map(String).join(', ');
    out.push(`${path} must be one of: ${shown}${schema.enum.length > 12 ? ', …' : ''}`);
  }
  if (typeof value === 'string') {
    const length = [...value].length;
    if (schema.minLength !== undefined && length < schema.minLength) out.push(`${path} must have at least ${schema.minLength} character(s)`);
    if (schema.maxLength !== undefined && length > schema.maxLength) out.push(`${path} must have at most ${schema.maxLength} characters`);
    if (schema.pattern !== undefined && !regexOf(schema.pattern).test(value)) out.push(`${path} has an invalid format`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) out.push(`${path} must be >= ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) out.push(`${path} must be <= ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) out.push(`${path} must have at least ${schema.minItems} item(s)`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) out.push(`${path} must have at most ${schema.maxItems} items`);
    if (schema.uniqueItems === true && new Set(value.map((x) => JSON.stringify(x))).size !== value.length) out.push(`${path} must not repeat items`);
    if (schema.items !== undefined) {
      for (let i = 0; i < value.length && out.length < MAX_PROBLEMS; i++) validate(schema.items, value[i], `${path}[${i}]`, out);
    }
  }
  if (isObject(value) && schema.type === 'object') {
    const props = schema.properties ?? {};
    for (const name of schema.required ?? []) {
      if (!Object.hasOwn(value, name) || value[name] === undefined) out.push(`${path}.${name} is required`);
    }
    for (const [k, v] of Object.entries(value)) {
      if (out.length >= MAX_PROBLEMS) break;
      // hasOwn: tên như "constructor" hay "__proto__" không được trỏ vào Object.prototype.
      const sub = Object.hasOwn(props, k) ? props[k] : undefined;
      if (sub !== undefined) {
        if (v !== undefined) validate(sub, v, `${path}.${k}`, out);
      } else if (schema.additionalProperties === false) {
        out.push(`${path}.${keyName(k)} is not allowed`);
      }
    }
  }
  return out;
}
