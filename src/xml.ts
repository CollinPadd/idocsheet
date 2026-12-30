import { array, attr, object, optional, type OptionalSchema, ParseError, parseXml, type Schema, string } from "caretparse";
import type { Idoc, Segment } from "./flat.ts";
import { CONTROL, type Layout, type SegmentLayout } from "./layout.ts";
import { InputError, quote } from "./problem.ts";

// ---------------------------------------------------------------- writing

function escape(value: string, owner: string): string {
  // Control characters cannot be written in XML 1.0 at all, and an unpaired surrogate is not text.
  if (/[\u0000-\u001f\u007f-\u009f\ufffe\uffff]/.test(value) || !value.isWellFormed()) {
    throw new InputError(`${owner}: ${quote(value)} holds a character that an IDoc cannot carry`);
  }
  return value.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
}

/** Writes IDocs in SAP's XML form. Empty fields are left out. */
export function writeXml(layout: Layout, idocs: readonly Idoc[]): string {
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', `<${layout.basicType}>`];
  const fields = (allowed: readonly { name: string; length: number }[], values: Readonly<Record<string, string>>, owner: string, pad: string): void => {
    for (const name of Object.keys(values)) if (!allowed.some((field) => field.name === name)) throw new InputError(`${owner} has no field ${quote(name)}`);
    for (const { name, length } of allowed) {
      const value = values[name] ?? "";
      if (value === "") continue;
      if (value.length > length) throw new InputError(`${owner}.${name}: ${quote(value)} is ${value.length} characters and the field holds ${length}; it was not cut`);
      out.push(`${pad}<${name}>${escape(value, `${owner}.${name}`)}</${name}>`);
    }
  };
  const write = (segment: Segment, among: readonly SegmentLayout[], pad: string): void => {
    const definition = among.find((candidate) => candidate.name === segment.name);
    if (!definition) throw new InputError(`${layout.basicType} has no segment ${quote(segment.name)} here`);
    out.push(`${pad}<${segment.name} SEGMENT="1">`);
    fields(definition.fields, segment.fields, segment.name, `${pad}  `);
    for (const child of segment.children) write(child, definition.children, `${pad}  `);
    out.push(`${pad}</${segment.name}>`);
  };
  for (const { control, segments } of idocs) {
    out.push('  <IDOC BEGIN="1">', '    <EDI_DC40 SEGMENT="1">');
    fields(CONTROL, control, "EDI_DC40", "      ");
    out.push("    </EDI_DC40>");
    for (const segment of segments) write(segment, layout.segments, "    ");
    out.push("  </IDOC>");
  }
  out.push(`</${layout.basicType}>`, "");
  return out.join("\n");
}

// ---------------------------------------------------------------- reading

type Shape = Record<string, Schema<unknown> | OptionalSchema<unknown>>;
type Raw = { [name: string]: string | Raw[] | undefined };

/** Turns the layout into a caretparse schema, so a wrong tag or value is reported at its line and column. */
function segmentSchema({ fields, children }: Pick<SegmentLayout, "fields" | "children">): Schema<Raw> {
  const shape: Shape = { SEGMENT: optional(attr(string())) };
  for (const { name } of fields) shape[name] = optional(string());
  for (const child of children) shape[child.name] = array(segmentSchema(child));
  return object(shape) as unknown as Schema<Raw>;
}

function toSegments(raw: Raw, definitions: readonly SegmentLayout[]): Segment[] {
  return definitions.flatMap((definition) =>
    ((raw[definition.name] ?? []) as Raw[]).map((entry) => ({
      name: definition.name,
      fields: pick(definition.fields, entry, definition.name),
      children: toSegments(entry, definition.children),
    })),
  );
}

function pick(fields: readonly { name: string; length: number }[], raw: Raw, owner: string): Record<string, string> {
  return Object.fromEntries(fields.map(({ name, length }) => {
    const value = ((raw[name] ?? "") as string).trimEnd();
    if (value.length > length) throw new InputError(`${owner}.${name}: ${quote(value)} is ${value.length} characters and the field holds ${length}`);
    return [name, value];
  }));
}

export function readXml(layout: Layout, input: string, file = "input.xml"): Idoc[] {
  const idoc: Shape = {
    BEGIN: optional(attr(string())),
    EDI_DC40: segmentSchema({ fields: CONTROL, children: [] }),
  };
  for (const segment of layout.segments) idoc[segment.name] = array(segmentSchema(segment));
  const root = /<([A-Z][A-Z0-9_]*)[\s/>]/.exec(input.slice(0, 2000))?.[1];
  if (root !== undefined && root !== layout.basicType) throw new InputError(`the file holds ${root}, and the layout is for ${layout.basicType}`);
  let parsed: { IDOC: Raw[] };
  try {
    parsed = parseXml(object({ IDOC: array(object(idoc)) }) as unknown as Schema<{ IDOC: Raw[] }>, input, { file });
  } catch (error) {
    if (error instanceof ParseError) throw new InputError(error.message);
    throw error;
  }
  if (parsed.IDOC.length === 0) throw new InputError("the file has no <IDOC> in it");
  return parsed.IDOC.map((raw) => {
    const control = pick(CONTROL, raw["EDI_DC40"] as unknown as Raw, "EDI_DC40");
    if (control["IDOCTYP"] !== layout.basicType) throw new InputError(`this IDoc is type ${quote(control["IDOCTYP"] ?? "")}, and the layout is for ${layout.basicType}`);
    return { control, segments: toSegments(raw, layout.segments) };
  });
}
