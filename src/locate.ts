import { equal, parseDecimal } from "./decimal.ts";
import { type FlatRecord, readRecords, slice } from "./flat.ts";
import { CONTROL, type Field, HEADER_WIDTH, type Layout, resolveSegment, type SegmentLayout } from "./layout.ts";
import { InputError, quote } from "./problem.ts";

/** A value, where it sits in the file, and what it belongs to. */
export interface Found {
  readonly line: number;
  readonly segment: string;
  /** Undefined when the segment is not in the layout, so only the position is known. */
  readonly field: string | undefined;
  readonly description: string;
  readonly value: string;
  /** Characters in the line, one-based and inclusive, as an editor counts them. */
  readonly from: number;
  readonly to: number;
  /** The same place counted in bytes, when accented letters make the two differ. */
  readonly bytes: { readonly from: number; readonly to: number } | undefined;
  /** From the IDoc down to the segment itself. */
  readonly chain: readonly string[];
  /** The value contains what was searched for, rather than being equal to it. */
  readonly partial: boolean;
}

interface Node {
  readonly record: FlatRecord;
  readonly definition: SegmentLayout | undefined;
  readonly fields: Readonly<Record<string, string>>;
  readonly parent: Node | undefined;
  readonly document: string;
}

/** Reads the file loosely: a segment the layout does not know is kept, not refused. */
function nodes(layout: Layout, input: string): Node[] {
  let document = "";
  let numbers = new Map<number, Node>();
  let latest = new Map<string, Node>();
  return readRecords(input).map((record) => {
    if (record.kind === "control") {
      document = record.head["DOCNUM"] ?? "";
      numbers = new Map();
      latest = new Map();
      return { record, definition: undefined, fields: record.head, parent: undefined, document };
    }
    const { SEGNAM = "", SEGNUM = "", PSGNUM = "" } = record.head;
    const definition = resolveSegment(layout, SEGNAM);
    const parent = Number(PSGNUM) > 0 ? numbers.get(Number(PSGNUM)) : definition?.parent === undefined ? undefined : latest.get(definition.parent);
    const node: Node = { record, definition, fields: definition ? slice(definition.fields, record.text.slice(HEADER_WIDTH)) : {}, parent, document };
    if (Number(SEGNUM) > 0) numbers.set(Number(SEGNUM), node);
    if (definition) latest.set(definition.name, node);
    return node;
  });
}

const nameOf = ({ record, definition }: Node): string => (record.kind === "control" ? "EDI_DC40" : (definition?.name ?? record.head["SEGNAM"] ?? ""));

function chain(node: Node): string[] {
  const steps: string[] = [];
  const seen = new Set<Node>();
  for (let at: Node | undefined = node; at && at.record.kind === "data" && !seen.has(at); at = at.parent) {
    seen.add(at);
    const { definition, fields, record } = at;
    const label = (definition?.label ?? []).filter((name) => fields[name]).map((name) => `${name} ${fields[name]}`).join(", ");
    steps.unshift(`${nameOf(at)} on line ${record.line}${label === "" ? "" : ` (${label})`}`);
  }
  return [`IDoc ${node.document}`, ...steps];
}

const utf8 = (text: string): number => Buffer.byteLength(text, "utf8");

function found(node: Node, field: Field | undefined, start: number, length: number, value: string, partial: boolean): Found {
  const { text, line } = node.record;
  const before = text.slice(0, start);
  const inside = text.slice(start, start + length).padEnd(length);
  const from = utf8(before) + 1;
  const bytes = from === start + 1 && utf8(inside) === length ? undefined : { from, to: from + utf8(inside) - 1 };
  return {
    line, segment: nameOf(node), field: field?.name, description: field?.description ?? "",
    value, from: start + 1, to: start + length, bytes, chain: chain(node), partial,
  };
}

const fieldsOf = (node: Node): readonly Field[] => (node.record.kind === "control" ? CONTROL : (node.definition?.fields ?? []));
const baseOf = (node: Node): number => (node.record.kind === "control" ? 0 : HEADER_WIDTH);

/** `75` finds `75.00`, `75.00-` does not; `4711` finds `0000004711`; `2026-12-20` finds `20261220`. */
function matcher(wanted: string): (value: string) => boolean {
  const number = parseDecimal(wanted);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(wanted) ? wanted.replaceAll("-", "") : undefined;
  const lower = wanted.toLowerCase();
  return (value) => {
    if (value.toLowerCase() === lower || value === day) return true;
    if (!number) return false;
    const other = parseDecimal(value.trim());
    return other !== undefined && equal(number, other);
  };
}

/** Finds every field holding a value. If none equals it, finds those that contain it. */
export function find(layout: Layout, input: string, wanted: string): Found[] {
  const target = wanted.trim();
  if (target === "") throw new InputError("nothing to search for");
  const all = nodes(layout, input);
  const matches = matcher(target);
  const search = (test: (value: string) => boolean, partial: boolean): Found[] =>
    all.flatMap((node) => fieldsOf(node)
      .filter(({ name }) => node.fields[name] && test(node.fields[name]))
      .map((field) => found(node, field, baseOf(node) + field.offset, field.length, node.fields[field.name] ?? "", partial)));
  const equalTo = search(matches, false);
  const unknown = all.flatMap((node) => {
    if (node.record.kind === "control" || node.definition) return [];
    const at = node.record.text.toLowerCase().indexOf(target.toLowerCase(), HEADER_WIDTH);
    return at === -1 ? [] : [found(node, undefined, at, target.length, node.record.text.slice(at, at + target.length), true)];
  });
  const known = equalTo.length > 0 ? equalTo : search((value) => value.toLowerCase().includes(target.toLowerCase()), true);
  return [...known, ...unknown].sort((a, b) => a.line - b.line || a.from - b.from);
}

/** Reads `SEGMENT.FIELD` or `SEGMENT[FIELD=value].FIELD`, and returns every match. */
export function show(layout: Layout, input: string, path: string): Found[] {
  const parts = /^([A-Za-z0-9_/]+)((?:\[[A-Za-z0-9_/]+=[^\]]*\])*)\.([A-Za-z0-9_/]+)$/.exec(path.trim());
  if (!parts) throw new InputError(`${quote(path)} is not a path; write it like E1EDK05[KSCHL=ZDET].BETRG`);
  const [, segmentName = "", filterText = "", fieldName = ""] = parts;
  const upper = segmentName.toUpperCase();
  const definition = upper === "EDI_DC40" ? undefined : resolveSegment(layout, upper);
  if (upper !== "EDI_DC40" && !definition) {
    throw new InputError(`${upper} is not in the ${layout.basicType} layout, which has ${[...layout.byName.keys()].join(", ")}`);
  }
  const available = definition?.fields ?? CONTROL;
  const lookup = (name: string): Field => {
    const field = available.find((candidate) => candidate.name === name.toUpperCase());
    if (!field) throw new InputError(`${upper} has no field ${name.toUpperCase()}; it has ${available.map((candidate) => candidate.name).join(", ")}`);
    return field;
  };
  const filters = [...filterText.matchAll(/\[([^=]+)=([^\]]*)\]/g)].map(([, name = "", value = ""]) => ({ name: lookup(name).name, matches: matcher(value.replace(/^"(.*)"$/, "$1").trim()) }));
  const field = lookup(fieldName);
  return nodes(layout, input)
    .filter((node) => (definition ? node.definition === definition : node.record.kind === "control"))
    .filter((node) => filters.every(({ name, matches }) => matches(node.fields[name] ?? "")))
    .map((node) => found(node, field, baseOf(node) + field.offset, field.length, node.fields[field.name] ?? "", false));
}

export function describeFound({ line, segment, field, description, value, from, to, bytes, chain: steps, partial }: Found): string {
  const name = field === undefined ? `${segment} (not in the layout)` : `${segment}.${field}`;
  const place = bytes ? `columns ${from}-${to} (bytes ${bytes.from}-${bytes.to})` : `columns ${from}-${to}`;
  const extra = [description, partial ? "contains the text" : ""].filter((part) => part !== "").join("; ");
  return [`line ${line}  ${name}  ${place}  ${quote(value)}`, ...(extra === "" ? [] : [`  ${extra}`]), `  in ${steps.join(" > ")}`].join("\n");
}

/** Lists a layout's positions, both ways people count them. */
export function describeLayout(layout: Layout): string {
  const out = [`${layout.basicType} (message type ${layout.messageType})`, ...layout.notes.map((note) => `  ${note}`)];
  for (const segment of layout.byName.values()) {
    out.push("", `${segment.name}  ${segment.description}${segment.parent ? `, under ${segment.parent}` : ""}`, "  field        length  in segment  in file line");
    for (const { name, length, offset, description } of segment.fields) {
      const own = `${offset + 1}-${offset + length}`;
      const file = `${HEADER_WIDTH + offset + 1}-${HEADER_WIDTH + offset + length}`;
      out.push(`  ${name.padEnd(12)} ${String(length).padStart(6)}  ${own.padEnd(10)}  ${file.padEnd(12)}  ${description}`.trimEnd());
    }
  }
  return out.join("\n");
}
