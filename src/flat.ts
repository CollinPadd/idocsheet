import { CONTROL, CONTROL_WIDTH, DATA, DATA_WIDTH, type Field, HEADER_WIDTH, type Layout, resolveSegment, type SegmentLayout } from "./layout.ts";
import { InputError, type Problem, quote } from "./problem.ts";

export interface Segment {
  readonly name: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly children: readonly Segment[];
  /** Line in the file it was read from. */
  readonly line?: number;
}

export interface Idoc {
  readonly control: Readonly<Record<string, string>>;
  readonly segments: readonly Segment[];
}

// ---------------------------------------------------------------- writing

/** Puts values at their positions. Refuses anything that would be cut or shift a neighbour. */
function pack(fields: readonly Field[], values: Readonly<Record<string, string>>, owner: string): string {
  const known = new Set(fields.map((field) => field.name));
  for (const name of Object.keys(values)) if (!known.has(name)) throw new InputError(`${owner} has no field ${quote(name)}`);
  return fields.map(({ name, length }) => {
    const value = values[name] ?? "";
    if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value)) {
      throw new InputError(`${owner}.${name}: ${quote(value)} holds a line break or control character, which would split the record`);
    }
    if (value.length > length) {
      throw new InputError(`${owner}.${name}: ${quote(value)} is ${value.length} characters and the field holds ${length}; it was not cut`);
    }
    return value.padEnd(length);
  }).join("");
}

/** Writes IDocs as fixed-width text, one record per line. */
export function writeFlat(layout: Layout, idocs: readonly Idoc[]): string {
  const lines: string[] = [];
  for (const { control, segments } of idocs) {
    lines.push(pack(CONTROL, control, "EDI_DC40"));
    const { DOCNUM = "", MANDT = "" } = control;
    let number = 0;
    const write = (segment: Segment, parent: SegmentLayout | undefined, parentNumber: number): void => {
      const definition = layout.byName.get(segment.name);
      if (!definition || definition.parent !== parent?.name) {
        throw new InputError(`${layout.basicType} has no segment ${quote(segment.name)} under ${parent?.name ?? "the top level"}`);
      }
      number += 1;
      if (number > 999_999) throw new InputError("an IDoc holds at most 999,999 segments");
      const own = number;
      lines.push(pack(DATA, {
        SEGNAM: definition.external,
        MANDT,
        DOCNUM,
        SEGNUM: String(own).padStart(6, "0"),
        PSGNUM: String(parentNumber).padStart(6, "0"),
        HLEVEL: String(definition.level).padStart(2, "0"),
        SDATA: pack(definition.fields, segment.fields, segment.name).trimEnd(),
      }, "EDI_DD40"));
      for (const child of segment.children) write(child, definition, own);
    };
    for (const segment of segments) write(segment, undefined, 0);
  }
  return lines.map((line) => `${line}\r\n`).join("");
}

// ---------------------------------------------------------------- reading

/** One line of a flat file, cut into its fixed fields but not yet judged. */
export interface FlatRecord {
  readonly line: number;
  readonly text: string;
  readonly kind: "control" | "data";
  readonly head: Readonly<Record<string, string>>;
}

export function slice(fields: readonly Field[], text: string): Record<string, string> {
  return Object.fromEntries(fields.map(({ name, offset, length }) => [name, text.slice(offset, offset + length).trimEnd()]));
}

/** Splits a flat file into records. Trailing spaces may be missing: many tools drop them. */
export function readRecords(input: string): FlatRecord[] {
  const text = input.startsWith("\ufeff") ? input.slice(1) : input;
  if (/^\s*</.test(text)) throw new InputError("this is XML, not a flat IDoc");
  const problems: Problem[] = [];
  const records: FlatRecord[] = [];
  text.split(/\r\n|\n|\r/).forEach((raw, index) => {
    if (raw.trim() === "") return;
    const line = index + 1;
    const kind = /^EDI_DC/.test(raw) ? "control" : "data";
    const width = kind === "control" ? CONTROL_WIDTH : DATA_WIDTH;
    const fail = (message: string): void => void problems.push({ severity: "error", line, message });
    if (raw.trimEnd().length > width) fail(`${raw.trimEnd().length} characters, but this kind of record has ${width}`);
    if (/[\u0000-\u0008\u000b-\u001f]/.test(raw)) fail("a control character; is this a text file in the right encoding?");
    const head = slice(kind === "control" ? CONTROL : DATA.slice(0, -1), raw);
    if (kind === "control" && head["TABNAM"] !== "EDI_DC40") fail(`control record ${quote(head["TABNAM"] ?? "")}; only EDI_DC40, used since SAP 4.0, is supported`);
    if (kind === "data" && records.length === 0) fail("a flat IDoc starts with an EDI_DC40 record");
    records.push({ line, text: raw, kind, head });
  });
  if (records.length === 0) throw new InputError("the file is empty");
  // A flat IDoc has no record count, so a transfer that stopped early can look
  // complete. When every other record is padded to full width and the last one
  // stops short without a line ending, the file was cut.
  const full = ({ kind, text: raw }: FlatRecord): boolean => raw.length >= (kind === "control" ? CONTROL_WIDTH : DATA_WIDTH);
  const last = records.at(-1);
  if (last && !full(last) && text.endsWith(last.text) && records.length > 1 && records.slice(0, -1).every(full)) {
    problems.push({ severity: "error", line: last.line, message: "the file stops partway through this record, so later records may be missing; get the whole file again" });
  }
  if (problems.length > 0) throw new InputError(problems);
  return records;
}

/** Reads a flat file into trees of segments, or throws with every problem found. */
export function readFlat(layout: Layout, input: string): Idoc[] {
  const problems: Problem[] = [];
  const idocs: { control: Record<string, string>; segments: Segment[] }[] = [];
  type Open = { definition: SegmentLayout; children: Segment[] };
  let numbers = new Map<number, Open>();
  let latest = new Map<string, Open>();

  for (const { line, text, kind, head } of readRecords(input)) {
    const fail = (message: string): void => void problems.push({ severity: "error", line, message });
    if (kind === "control") {
      if (head["IDOCTYP"] !== layout.basicType) fail(`this IDoc is type ${quote(head["IDOCTYP"] ?? "")}, and the layout is for ${layout.basicType}`);
      idocs.push({ control: { ...head }, segments: [] });
      numbers = new Map();
      latest = new Map();
      continue;
    }
    const idoc = idocs.at(-1);
    if (!idoc) continue;
    const { SEGNAM = "", DOCNUM = "", SEGNUM = "", PSGNUM = "" } = head;
    if (DOCNUM !== idoc.control["DOCNUM"]) fail(`IDoc number ${quote(DOCNUM)} does not match the control record's ${quote(idoc.control["DOCNUM"] ?? "")}`);
    const definition = resolveSegment(layout, SEGNAM);
    if (!definition) {
      fail(`segment ${quote(SEGNAM)} is not in the ${layout.basicType} layout`);
      continue;
    }
    const sdata = text.slice(HEADER_WIDTH);
    const beyond = sdata.slice(definition.width);
    if (beyond.trim() !== "") {
      fail(`${quote(beyond.trim())} sits past the ${definition.width} characters the layout gives ${definition.name}; the file may use a newer version of the segment`);
    }

    // SAP's documentation says senders may leave SEGNUM and PSGNUM out, so a
    // missing parent is worked out from the layout instead.
    let parent: Open | undefined;
    if (!/^\d*$/.test(SEGNUM) || !/^\d*$/.test(PSGNUM)) fail(`SEGNUM ${quote(SEGNUM)} or PSGNUM ${quote(PSGNUM)} is not a number`);
    else if (Number(PSGNUM) > 0) {
      parent = numbers.get(Number(PSGNUM));
      if (!parent) fail(`parent segment ${PSGNUM} does not appear before this line`);
      else if (parent.definition.name !== definition.parent) fail(`${definition.name} belongs under ${definition.parent ?? "the top level"}, not ${parent.definition.name}`);
    } else if (definition.parent !== undefined) {
      parent = latest.get(definition.parent);
      if (!parent) fail(`${definition.name} belongs under ${definition.parent}, and there is none before this line`);
    }
    const open: Open = { definition, children: [] };
    (parent?.children ?? idoc.segments).push({ name: definition.name, fields: slice(definition.fields, sdata), children: open.children, line });
    if (Number(SEGNUM) > 0) {
      if (numbers.has(Number(SEGNUM))) fail(`segment number ${SEGNUM} is used twice in this IDoc`);
      numbers.set(Number(SEGNUM), open);
    }
    latest.set(definition.name, open);
    for (const child of layout.byName.values()) if (under(layout, child, definition.name)) latest.delete(child.name);
  }
  if (problems.length > 0) throw new InputError(problems);
  return idocs;
}

function under(layout: Layout, segment: SegmentLayout, ancestor: string): boolean {
  for (let at = segment.parent; at !== undefined; at = layout.byName.get(at)?.parent) if (at === ancestor) return true;
  return false;
}

// --------------------------------------------------------------- encoding

/** Decodes a file as UTF-8, refusing bytes that are not, or as the encoding named. */
export function decode(bytes: Uint8Array, encoding = "utf-8"): string {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch (error) {
    if (error instanceof RangeError) throw new InputError(`unknown encoding ${quote(encoding)}`);
    throw new InputError(`the file is not valid ${encoding}; if it came from an older SAP system, try --encoding windows-1252`);
  }
}
