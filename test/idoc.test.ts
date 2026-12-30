import assert from "node:assert/strict";
import { test } from "node:test";
import { fromIdocs, toIdocs } from "../src/convert.ts";
import { decode, readFlat, writeFlat } from "../src/flat.ts";
import { CONTROL, CONTROL_WIDTH, DATA, DATA_WIDTH, HEADER_WIDTH, parseLayout } from "../src/layout.ts";
import { readXml, writeXml } from "../src/xml.ts";
import { awkward, book, charges, check, freight, messages, options, orders, problemsOf, raw } from "./helpers.ts";

const flat = (rows = [raw(2), raw(3)]): string => writeFlat(freight, toIdocs(freight, charges(rows), options));
const patch = (text: string, line: number, column: number, value: string): string => {
  const lines = text.split("\r\n");
  const old = lines[line - 1] ?? "";
  lines[line - 1] = old.slice(0, column - 1) + value + old.slice(column - 1 + value.length);
  return lines.join("\r\n");
};
const refusal = (text: string): string => messages(problemsOf(() => readFlat(freight, text)));

test("the record sizes are SAP's: 524 for the control record, 63 + 1000 for data", () => {
  assert.equal(CONTROL_WIDTH, 524);
  assert.equal(HEADER_WIDTH, 63);
  assert.equal(DATA_WIDTH, 1063);
  assert.deepEqual(DATA.map(({ name, offset }) => [name, offset + 1]), [["SEGNAM", 1], ["MANDT", 31], ["DOCNUM", 34], ["SEGNUM", 50], ["PSGNUM", 56], ["HLEVEL", 62], ["SDATA", 64]]);
  assert.equal(CONTROL.length, 36);
});

test("flat records have the right width, names, numbers and parents", () => {
  const lines = flat([raw(2), raw(3), raw(4, { bol: "BOL-2" })]).split("\r\n");
  assert.deepEqual(lines.map(({ length }) => length), [524, 1063, 1063, 1063, 524, 1063, 1063, 0]);
  assert.deepEqual(lines.filter((line) => line.startsWith("Z2")).map((line) => line.slice(0, 63).replace(/ +/g, " ")), [
    "Z2FCSHP000 100000000000000000100000100000002",
    "Z2FCCHG000 100000000000000000100000200000103",
    "Z2FCCHG000 100000000000000000100000300000103",
    "Z2FCSHP000 100000000000000000200000100000002",
    "Z2FCCHG000 100000000000000000200000200000103",
  ]);
  assert.equal(lines[2]?.slice(188, 206).trim(), "150.00");
});

for (const [name, back] of [
  ["flat", () => readFlat(freight, decode(Buffer.from(writeFlat(freight, toIdocs(freight, charges(awkward), options)), "utf8")))],
  ["XML", () => readXml(freight, writeXml(freight, toIdocs(freight, charges(awkward), options)))],
] as const) {
  test(`awkward values survive a trip through ${name}`, () => {
    const byReference = (list: readonly { reference: string }[]) => [...list].sort((a, b) => (a.reference < b.reference ? -1 : 1));
    const result = check(fromIdocs(back(), book));
    assert.deepEqual(result.problems.filter(({ severity }) => severity === "error"), []);
    assert.deepEqual(byReference(result.charges), byReference(charges(awkward)));
  });
}

test("a value that does not fit is refused, never cut", () => {
  const [idoc] = toIdocs(freight, charges([raw(2)]), options);
  assert.ok(idoc);
  const long = { ...idoc, segments: [{ name: "Z1FCSHP", fields: { BOLNR: "B".repeat(36) }, children: [] }] };
  for (const write of [writeFlat, writeXml]) assert.throws(() => write(freight, [long]), /Z1FCSHP\.BOLNR: .* is 36 characters and the field holds 35; it was not cut/);
});

test("a line break in a value cannot forge a record", () => {
  const [idoc] = toIdocs(freight, charges([raw(2)]), options);
  assert.ok(idoc);
  for (const value of ["a\nEDI_DC40", "a\r", "a\u0085", "a\u2028"]) {
    const forged = { ...idoc, segments: [{ name: "Z1FCSHP", fields: { BOLNR: value }, children: [] }] };
    assert.throws(() => writeFlat(freight, [forged]), /control character/, JSON.stringify(value));
  }
  const unknown = { ...idoc, segments: [{ name: "Z1FCSHP", fields: { NOPE: "x" }, children: [] }] };
  for (const write of [writeFlat, writeXml]) assert.throws(() => write(freight, [unknown]), /no field "NOPE"/);
});

test("reads files with trailing spaces dropped, other line endings and a byte order mark", () => {
  const text = flat();
  const expected = readFlat(freight, text);
  for (const variant of [text.replace(/ +\r\n/g, "\n"), text.replace(/\r\n/g, "\r"), `\ufeff${text}`, `${text}\n\n`]) {
    assert.deepEqual(readFlat(freight, variant).map(({ segments }) => segments), expected.map(({ segments }) => segments));
  }
});

test("a file cut off partway through a record is refused, even when the fields that are left look complete", () => {
  const whole = flat([raw(2), raw(3), raw(4)]);
  const end = whole.split("\r\n").slice(0, 3).join("\r\n").length;
  assert.match(refusal(whole.slice(0, end - 100)), /^3: the file stops partway through this record/m);
  assert.match(refusal(whole.slice(0, end - 1)), /^3: the file stops partway/m);
  // Not cut: only the final line ending is missing, or every record was trimmed.
  assert.equal(readFlat(freight, whole.trimEnd().padEnd(whole.length - 2)).length, 1);
  assert.equal(readFlat(freight, whole.split("\r\n").map((line) => line.trimEnd()).join("\n").trimEnd()).length, 1);
});

test("works out the parent when a sender leaves SEGNUM and PSGNUM empty", () => {
  const text = flat([raw(2), raw(3), raw(4, { bol: "BOL-2" })]);
  const bare = text.split("\r\n").map((line) => (line.startsWith("Z2") ? line.slice(0, 49) + " ".repeat(14) + line.slice(63) : line)).join("\r\n");
  assert.deepEqual(readFlat(freight, bare), readFlat(freight, text));
});

test("reads the trailing minus and zero padding SAP writes", () => {
  const text = patch(flat([raw(2)]), 3, 189, "150.00-".padEnd(18));
  assert.match(messages(check(fromIdocs(readFlat(freight, text), book)).problems), /3: Amount billed is negative/);
  const padded = patch(flat([raw(2)]), 3, 189, "000000000000150.00");
  assert.equal(check(fromIdocs(readFlat(freight, padded), book)).charges[0]?.amount, "150.00");
});

test("damaged flat files are refused with the line to look at", () => {
  const text = flat();
  assert.match(refusal(""), /empty/);
  assert.match(refusal("hello"), /1: a flat IDoc starts with an EDI_DC40 record/);
  assert.match(refusal("<ZFRTCHG01/>"), /XML, not a flat IDoc/);
  assert.match(refusal(patch(text, 1, 1, "EDI_DC  ")), /only EDI_DC40/);
  assert.match(refusal(patch(text, 1, 40, "ORDERS05 ")), /type "ORDERS05", and the layout is for ZFRTCHG01/);
  assert.match(refusal(patch(text, 3, 1, "Z2OTHER000")), /3: segment "Z2OTHER000" is not in the ZFRTCHG01 layout/);
  assert.match(refusal(patch(text, 3, 34, "9999999999999999")), /3: IDoc number .* does not match/);
  assert.match(refusal(patch(text, 3, 56, "000009")), /3: parent segment 000009 does not appear before/);
  assert.match(refusal(patch(text, 4, 56, "000002")), /4: Z1FCCHG belongs under Z1FCSHP, not Z1FCCHG/);
  assert.match(refusal(patch(text, 4, 50, "000002")), /4: segment number 000002 is used twice/);
  assert.match(refusal(patch(text, 3, 50, "00000x")), /not a number/);
  assert.match(refusal(patch(text, 3, 400, "surprise")), /3: "surprise" sits past the 226 characters/);
  assert.match(refusal(text.replace("\r\n", `${"x".repeat(9)}\r\n`)), /533 characters, but this kind of record has 524/);
  assert.match(refusal(patch(text, 3, 100, "\u0000")), /control character/);
});

test("bytes that are not the stated encoding are refused", () => {
  const latin = Buffer.from("EDI_DC40 é", "latin1");
  assert.throws(() => decode(latin), /not valid utf-8; .*windows-1252/);
  assert.equal(decode(latin, "windows-1252"), "EDI_DC40 é");
  assert.throws(() => decode(latin, "nonsense"), /unknown encoding/);
});

test("damaged XML is refused with a position", () => {
  const xml = writeXml(freight, toIdocs(freight, charges([raw(2)]), options));
  const reason = (text: string): string => messages(problemsOf(() => readXml(freight, text, "in.xml")));
  assert.match(reason(xml.replaceAll("CHGAMT", "CHGAMTX")), /in\.xml:\d+:\d+ unknown element "CHGAMTX"; did you mean "CHGAMT"/);
  assert.match(reason(xml.replace("</CHGAMT>", "")), /in\.xml:\d+:\d+/);
  assert.match(reason(`<!DOCTYPE a [<!ENTITY b "c">]>${xml.slice(xml.indexOf("\n") + 1)}`), /DOCTYPE/);
  assert.match(reason("<ORDERS05/>"), /holds ORDERS05/);
  assert.match(reason("<ZFRTCHG01></ZFRTCHG01>"), /no <IDOC>/);
  assert.match(reason(xml.replace("BOL-1<", `${"B".repeat(40)}<`)), /40 characters and the field holds 35/);
});

test("the carrier's code and the standard code in a file must agree", () => {
  const text = patch(flat([raw(2, { code: "D01" })]), 3, 99, "LH-DRAY".padEnd(20));
  assert.match(messages(check(fromIdocs(readFlat(freight, text), book)).problems), /CHGCODE is "LH-DRAY", but the carrier's code "D01" means AC-DETENTION/);
});

test("bad layouts are refused", () => {
  const layout = (segment: object): string => JSON.stringify({ basicType: "Z", messageType: "Z", segments: [{ name: "Z1A", level: 1, fields: [{ name: "A", length: 5 }], ...segment }] });
  assert.equal(parseLayout(layout({})).byName.get("Z1A")?.width, 5);
  assert.throws(() => parseLayout(layout({ fields: [{ name: "A", length: 600 }, { name: "B", length: 600 }] })), /1200 characters wide/);
  assert.throws(() => parseLayout(layout({ fields: [{ name: "A", length: 1 }, { name: "A", length: 1 }] })), /listed twice/);
  assert.throws(() => parseLayout(layout({ fields: [{ name: "A", length: 0 }] })), /length 0/);
  assert.throws(() => parseLayout(layout({ label: ["B"] })), /no field "B"/);
  assert.throws(() => parseLayout(layout({ children: [{ name: "Z1A", level: 2, fields: [{ name: "A", length: 1 }] }] })), /listed twice/);
  assert.throws(() => parseLayout(layout({ lenght: 1 })), /unknown key "lenght"/);
  assert.equal(orders.byName.get("E1EDP05")?.parent, "E1EDP01");
});
