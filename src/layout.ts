import { readFileSync } from "node:fs";
import { array, integer, object, optional, parseJson, type Schema, string } from "caretparse";
import { InputError, quote } from "./problem.ts";

/** One field, with its place inside its own segment. Zero-based. */
export interface Field {
  readonly name: string;
  readonly length: number;
  readonly offset: number;
  readonly description: string;
}

export interface SegmentLayout {
  /** The segment type, as XML and SAP's screens show it: `E1EDK05`. */
  readonly name: string;
  /** The name written in flat files, which often carries a version: `Z2FCCHG000`. */
  readonly external: string;
  readonly level: number;
  readonly description: string;
  readonly fields: readonly Field[];
  /** Fields that say which one of several this is, for messages. */
  readonly label: readonly string[];
  readonly children: readonly SegmentLayout[];
  readonly parent: string | undefined;
  readonly width: number;
}

export interface Layout {
  readonly basicType: string;
  readonly messageType: string;
  readonly notes: readonly string[];
  readonly segments: readonly SegmentLayout[];
  /** Every segment at any depth, by type name. */
  readonly byName: ReadonlyMap<string, SegmentLayout>;
}

const FOLDER = new URL("../layouts/", import.meta.url);

const rawField = object({ name: string(), length: integer(), description: optional(string()) });

interface RawSegment {
  name: string;
  external?: string;
  level: number;
  description?: string;
  label?: string[];
  fields: { name: string; length: number; description?: string }[];
  children?: RawSegment[];
}

/** caretparse has no recursive schemas, so nest as deep as an IDoc sensibly goes. */
function rawSegment(depth: number): Schema<RawSegment> {
  const shape = {
    name: string(),
    external: optional(string()),
    level: integer(),
    description: optional(string()),
    label: optional(array(string())),
    fields: array(rawField),
  };
  return depth === 0 ? object(shape) : object({ ...shape, children: optional(array(rawSegment(depth - 1))) });
}

const rawLayout = object({
  basicType: string(),
  messageType: string(),
  notes: optional(array(string())),
  sources: optional(array(string())),
  segments: array(rawSegment(8)),
});

const NAME = /^[A-Z0-9_/]{1,30}$/;
export const SDATA = 1000;

function place(fields: RawSegment["fields"], owner: string): Field[] {
  const seen = new Set<string>();
  let offset = 0;
  return fields.map(({ name, length, description = "" }) => {
    if (!NAME.test(name) || seen.has(name)) throw new InputError(`layout: field ${quote(name)} of ${owner} is misnamed or listed twice`);
    if (length < 1 || length > SDATA) throw new InputError(`layout: ${owner}.${name} has length ${length}`);
    seen.add(name);
    const field = { name, length, offset, description };
    offset += length;
    return field;
  });
}

export function parseLayout(text: string, file = "layout.json"): Layout {
  const raw = parseJson(rawLayout, text, { file });
  const byName = new Map<string, SegmentLayout>();
  const externals = new Set<string>();
  const build = (segment: RawSegment, parent: string | undefined): SegmentLayout => {
    const { name, external = name, level, description = "", label = [], children = [] } = segment;
    if (!NAME.test(name) || !NAME.test(external) || name.startsWith("EDI_")) throw new InputError(`layout: bad segment name ${quote(name)}`);
    if (byName.has(name) || externals.has(external)) throw new InputError(`layout: segment ${name} is listed twice`);
    if (level < 1 || level > 99) throw new InputError(`layout: ${name} has level ${level}`);
    const fields = place(segment.fields, name);
    const width = fields.reduce((sum, field) => sum + field.length, 0);
    if (width === 0 || width > SDATA) throw new InputError(`layout: ${name} is ${width} characters wide; a segment holds 1 to ${SDATA}`);
    const stray = label.find((wanted) => !fields.some((field) => field.name === wanted));
    if (stray !== undefined) throw new InputError(`layout: ${name} has no field ${quote(stray)} to use as a label`);
    externals.add(external);
    byName.set(name, undefined as never); // keeps the order parents first
    const built: SegmentLayout = { name, external, level, description, fields, label, parent, width, children: children.map((child) => build(child, name)) };
    byName.set(name, built);
    return built;
  };
  const segments = raw.segments.map((segment) => build(segment, undefined));
  if (segments.length === 0) throw new InputError("layout: no segments");
  return { basicType: raw.basicType, messageType: raw.messageType, notes: raw.notes ?? [], segments, byName };
}

export function loadLayout(path: string | URL): Layout {
  return parseLayout(readFileSync(path, "utf8"), String(path).split(/[\\/]/).at(-1));
}

/** Layouts that ship with the tool, by file name without `.json`. */
export function builtInLayout(name: "freight-charges" | "orders05-part"): Layout {
  return loadLayout(new URL(`${name}.json`, FOLDER));
}

/**
 * Finds the segment a flat file means. Files name the released definition,
 * such as `E2EDK05001`, while everything else calls it `E1EDK05`.
 */
export function resolveSegment(layout: Layout, written: string): SegmentLayout | undefined {
  const exact = layout.byName.get(written);
  if (exact) return exact;
  for (const segment of layout.byName.values()) if (segment.external === written) return segment;
  const versioned = /^([A-Z])2(.*?)(\d{3})?$/.exec(written);
  if (!versioned) return undefined;
  const [, letter, rest] = versioned;
  return layout.byName.get(`${letter}1${rest}`) ?? layout.byName.get(`${letter}1${rest}${versioned[3] ?? ""}`);
}

// ------------------------------------------------- the records around it

const rawRecord = object({ name: string(), fields: array(rawField) });
const envelope = parseJson(
  object({ sources: array(string()), control: rawRecord, data: rawRecord }),
  readFileSync(new URL("envelope.json", FOLDER), "utf8"),
  { file: "envelope.json" },
);

/** EDI_DC40: one per IDoc, 524 characters. */
export const CONTROL: readonly Field[] = place(envelope.control.fields, "EDI_DC40");
/** EDI_DD40: one per segment, 1,063 characters. The last field holds the segment. */
export const DATA: readonly Field[] = place(envelope.data.fields, "EDI_DD40");

export const CONTROL_WIDTH = CONTROL.reduce((sum, field) => sum + field.length, 0);
/** Characters before a segment's own fields begin. */
export const HEADER_WIDTH = DATA.at(-1)?.offset ?? 0;
export const DATA_WIDTH = HEADER_WIDTH + SDATA;
