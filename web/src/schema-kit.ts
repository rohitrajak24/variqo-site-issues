// Runtime schema validation primitives for Worker JSON responses.
export class SchemaError extends Error {}

export function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SchemaError(`${what}: object expected`);
  }
  return value as Record<string, unknown>;
}

export function text(source: Record<string, unknown>, key: string, what: string): string {
  const value = source[key];
  if (typeof value !== "string") {
    throw new SchemaError(`${what}.${key}: text expected`);
  }
  return value;
}

export function textOrNull(source: Record<string, unknown>, key: string, what: string): string | null {
  const value = source[key];
  if (value !== null && typeof value !== "string") {
    throw new SchemaError(`${what}.${key}: text or null expected`);
  }
  return value;
}

export function optText(source: Record<string, unknown>, key: string, what: string): string | null {
  const value = source[key];
  return value === undefined ? null : textOrNull({ [key]: value }, key, what);
}

export function list(source: Record<string, unknown>, key: string, what: string): unknown[] {
  const value = source[key];
  if (!Array.isArray(value)) {
    throw new SchemaError(`${what}.${key}: list expected`);
  }
  return value as unknown[];
}

export function intReq(source: Record<string, unknown>, key: string, what: string): number {
  const value = source[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new SchemaError(`${what}.${key}: integer expected`);
  }
  return value;
}
