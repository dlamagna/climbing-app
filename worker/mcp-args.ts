// Checks a tool call's arguments against the tool's own inputSchema, so every MCP tool enforces the limits it
// advertises (#198). worker/mcp.ts runs this before any tool. Only the JSON Schema keywords the tools use are
// checked; worker/mcpTools.test.ts fails when a tool advertises another one.

import { BadRequest } from "./errors";
import { isIsoDate } from "./injury-dates";

export interface Schema {
  type?: string | readonly string[];
  enum?: readonly unknown[];
  pattern?: string;
  format?: string; // only "date": a real day written YYYY-MM-DD
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: readonly string[];
  additionalProperties?: Schema;
}

const TYPES: Record<string, { is: (v: unknown) => boolean; name: string }> = {
  string: { is: (v) => typeof v === "string", name: "text" },
  number: { is: (v) => typeof v === "number" && Number.isFinite(v), name: "a number" },
  integer: { is: (v) => Number.isInteger(v), name: "a whole number" },
  boolean: { is: (v) => typeof v === "boolean", name: "true or false" },
  array: { is: (v) => Array.isArray(v), name: "a list" },
  object: { is: (v) => typeof v === "object" && v !== null && !Array.isArray(v), name: "an object" },
  null: { is: (v) => v === null, name: "null" },
};

const allows = (s: Schema, type: string) => [s.type].flat().includes(type);

const oneOfText = (values: readonly unknown[]) => `must be one of ${values.filter((e) => e !== null).join(", ")}`;
const items = (n: number) => `${n} ${n === 1 ? "item" : "items"}`;
const bounded = (s: Schema) => allows(s, "integer") && s.minimum !== undefined && s.maximum !== undefined;
const rangeText = (s: Schema) => `must be a whole number ${s.minimum}-${s.maximum}`;

// What to say about a required argument that wasn't passed: what to pass, where the schema says it briefly.
function missingText(s: Schema): string {
  if (s.enum) return oneOfText(s.enum);
  if (s.type === "object") return "must be an object";
  return "is required";
}

function check(v: unknown, s: Schema, path: string): void {
  const fail = (what: string): never => {
    throw new BadRequest(`${path} ${what}`);
  };
  const types = s.type === undefined ? [] : [s.type].flat();
  if (types.length && !types.some((t) => TYPES[t].is(v))) {
    if (s.format === "date") fail("must be YYYY-MM-DD");
    fail(`must be ${types.filter((t) => t !== "null").map((t) => TYPES[t].name).join(" or ")}`);
  }
  if (v === null) return;
  if (s.enum && !s.enum.includes(v)) fail(oneOfText(s.enum));
  if (typeof v === "string") {
    if (s.format === "date" && !isIsoDate(v)) fail("must be YYYY-MM-DD");
    // "\S" is how a schema says "not blank".
    if (s.pattern && !new RegExp(s.pattern).test(v)) fail(s.pattern === "\\S" ? "must not be blank" : `must match ${s.pattern}`);
  }
  if (typeof v === "number") {
    if (bounded(s) && (v < s.minimum! || v > s.maximum!)) fail(rangeText(s));
    if (s.minimum !== undefined && v < s.minimum) fail(`must be at least ${s.minimum}`);
    if (s.maximum !== undefined && v > s.maximum) fail(`must be at most ${s.maximum}`);
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) fail(`must have at least ${items(s.minItems)}`);
    if (s.maxItems !== undefined && v.length > s.maxItems) fail(`must have at most ${items(s.maxItems)}`);
    if (s.items) v.forEach((item, i) => check(item, s.items!, `${path}[${i}]`));
  } else if (typeof v === "object") {
    checkObject(v as Record<string, unknown>, s, `${path}.`);
  }
}

// Properties the schema doesn't name are left to the tool. An optional property sent as null counts as left out,
// as the tools treat it, even where the schema doesn't name null.
function checkObject(o: Record<string, unknown>, s: Schema, prefix: string): void {
  for (const name of s.required ?? []) {
    const property = s.properties?.[name] ?? {};
    const missing = o[name] === undefined || (o[name] === null && !allows(property, "null"));
    if (missing) throw new BadRequest(`${prefix}${name} ${missingText(property)}`);
  }
  for (const [name, value] of Object.entries(o)) {
    const property = s.properties && Object.hasOwn(s.properties, name) ? s.properties[name] : s.additionalProperties;
    if (!property || value === undefined) continue;
    // In a map (additionalProperties) null is a value, not an omission, so it is checked like any other.
    if (value === null && property !== s.additionalProperties && !allows(property, "null")) continue;
    check(value, property, `${prefix}${name}`);
  }
}

// Throws BadRequest naming the first argument outside the schema.
export function checkArgs(args: unknown, schema: Schema): asserts args is Record<string, unknown> {
  if (!TYPES.object.is(args)) throw new BadRequest("arguments must be an object");
  checkObject(args as Record<string, unknown>, schema, "");
}
