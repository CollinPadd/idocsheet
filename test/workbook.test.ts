import assert from "node:assert/strict";
import { test } from "node:test";
import { type Cell, openXlsx, saveXlsx, writeXlsx } from "hucre/xlsx";
import { FIELDS, type FieldName, TITLES } from "../src/charges.ts";
import { fromIdocs, toIdocs } from "../src/convert.ts";
import { readFlat, writeFlat } from "../src/flat.ts";
import { makeTemplate, readWorkbook } from "../src/workbook.ts";
import { readXml, writeXml } from "../src/xml.ts";
import { InputError } from "../src/problem.ts";
import { awkward, book, charges, check, freight, messages, options, raw } from "./helpers.ts";

const open = (bytes: Uint8Array) => openXlsx(bytes, { readStyles: true });
const col = (field: FieldName): number => FIELDS.indexOf(field);

/** A template with some cells replaced, as if someone had typed in them. */
async function typed(changes: Record<string, Partial<Cell>>, rows = [raw(2)]): Promise<Uint8Array> {
  const copy = await open(await makeTemplate(book, charges(rows), 5));
  const sheet = copy.sheets[0];
  assert.ok(sheet?.cells);
  for (const [key, cell] of Object.entries(changes)) {
    const [row = 0, at = 0] = key.split(",").map(Number);
    sheet.cells.set(key, { type: "string", value: null, ...cell } as Cell);
    (sheet.rows[row] ??= [])[at] = cell.value ?? null;
  }
  return saveXlsx(copy);
}

const complaint = async (field: FieldName, cell: Partial<Cell>): Promise<string> =>
  messages(check((await readWorkbook(await typed({ [`1,${col(field)}`]: cell }))).rows).problems);

test("the template has a locked header, open cells, text columns and lists to pick from", async () => {
  const { sheets } = await open(await makeTemplate(book, [], 50));
  const [sheet, codes, , lists] = sheets;
  assert.ok(sheet && codes && lists);
  assert.deepEqual(sheet.rows[0], [...FIELDS.map((field) => TITLES[field]), "What to fix"]);
  assert.equal(sheet.protection?.sheet, true);
  assert.notEqual(sheet.cells?.get("0,0")?.style?.protection?.locked, false);
  assert.equal(sheet.protection?.formatCells, true, "people are told to format cells as Text, so they must be able to");
  for (const field of FIELDS) assert.equal(sheet.cells?.get(`50,${col(field)}`)?.style?.protection?.locked, false, field);
  assert.equal(sheet.cells?.get(`1,${col("bol")}`)?.style?.numFmt, "@");
  assert.equal(sheet.cells?.get(`1,${col("reference")}`)?.style?.numFmt, "@");
  const validation = (field: FieldName) => sheet.dataValidations?.find(({ range }) => range.startsWith(String.fromCharCode(65 + col(field))));
  assert.equal(validation("site")?.formula1, "Lists!$A$1:$A$7");
  assert.equal(validation("site")?.range, "A2:A51");
  assert.equal(validation("code")?.formula1, `Codes!$A$2:$A$${book.codes.length + 1}`);
  assert.equal(codes.rows.length, book.codes.length + 1);
  assert.deepEqual(lists.rows.map((row) => row[0]), [...book.sites]);
  assert.equal(lists.hidden, true);
});

for (const [name, trip] of [
  ["Excel alone", (list: ReturnType<typeof charges>) => list],
  ["Excel, flat IDoc and Excel again", (list: ReturnType<typeof charges>) => check(fromIdocs(readFlat(freight, writeFlat(freight, toIdocs(freight, list, options))), book)).charges],
  ["Excel, XML and Excel again", (list: ReturnType<typeof charges>) => check(fromIdocs(readXml(freight, writeXml(freight, toIdocs(freight, list, options))), book)).charges],
] as const) {
  test(`awkward values survive ${name}`, async () => {
    const throughExcel = async (list: ReturnType<typeof charges>) => {
      const result = check((await readWorkbook(await makeTemplate(book, list, 5))).rows);
      assert.deepEqual(result.problems.filter(({ severity }) => severity === "error"), []);
      return result.charges;
    };
    const start = charges(awkward);
    const end = await throughExcel(trip(await throughExcel(start)));
    const sorted = (list: ReturnType<typeof charges>) => [...list].sort((a, b) => (a.reference < b.reference ? -1 : 1));
    assert.deepEqual(sorted(end), sorted(start));
  });
}

test("a thousand random amounts come back to the cent", async () => {
  let seed = 42;
  const next = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
  const rows = Array.from({ length: 1000 }, (_, index) => {
    const amount = `${next(1_000_000_000)}.${String(next(99) + 1).padStart(2, "0")}`;
    return raw(index + 2, { quantity: "1", unitRate: amount, amount });
  });
  const back = check(fromIdocs(readFlat(freight, writeFlat(freight, toIdocs(freight, check((await readWorkbook(await makeTemplate(book, charges(rows), 1))).rows).charges, options))), book));
  assert.deepEqual(back.charges.map(({ amount }) => amount), rows.map(({ values }) => values.amount));
});

test("IDs that Excel has already damaged are refused, not repaired", async () => {
  assert.match(await complaint("bol", { value: 70012, type: "number" }), /stored as a number, so Excel may have dropped leading zeros/);
  assert.match(await complaint("reference", { value: 1.2345678901234567e19, type: "number" }), /rounded long digits/);
  assert.match(await complaint("bol", { value: new Date("2026-12-01T00:00:00Z"), type: "date" }), /turned into a date by Excel/);
});

test("cells that hold no usable value say why", async () => {
  assert.match(await complaint("amount", { value: null, formula: "F2*G2", type: "formula" }), /formula with no saved result/);
  assert.match(await complaint("amount", { value: "#N/A", type: "error" }), /shows "#N\/A"/);
  assert.match(await complaint("site", { value: true, type: "boolean" }), /TRUE or FALSE/);
  assert.match(await complaint("incurredOn", { value: 46370, type: "number", style: { numFmt: "0" } }), /is the number 46370, not a date/);
  assert.match(await complaint("incurredOn", { value: "12/14/2026" }), /write it like 2026-12-20/);
  assert.match(await complaint("amount", { value: 1e300, type: "number" }), /not a plain number|too large/);
});

test("formulas with a saved result and binary noise are read as Excel shows them", async () => {
  const bytes = await typed({ [`1,${col("amount")}`]: { value: null, formula: "F2*G2", formulaResult: 150.00000000000003, type: "formula" } });
  assert.equal(check((await readWorkbook(bytes)).rows).charges[0]?.amount, "150.00");
});

test("the marked copy colours the cells, explains them, and leaves the rest alone", async () => {
  const bytes = await typed({ [`1,${col("bol")}`]: { value: "" }, [`2,${col("incurredOn")}`]: { value: new Date("2027-01-05T00:00:00Z"), type: "date", style: { numFmt: "yyyy-mm-dd" } } }, [raw(2), raw(3)]);
  const before = Buffer.from(bytes).toString("base64");
  const filled = await readWorkbook(bytes);
  const { problems } = check(filled.rows);
  const marked = await filled.annotate(problems);
  assert.equal(Buffer.from(bytes).toString("base64"), before);

  const sheet = (await open(marked)).sheets[0];
  const fill = (key: string): string => {
    const found = sheet?.cells?.get(key)?.style?.fill;
    return found?.type === "pattern" ? (found.fgColor?.rgb ?? "") : "";
  };
  assert.match(fill(`1,${col("bol")}`), /FFC7CE$/);
  assert.match(fill(`2,${col("incurredOn")}`), /FFEB9C$/);
  assert.equal(fill(`1,${col("site")}`), "");
  assert.equal(sheet?.rows[1]?.[FIELDS.length], "BOL number is missing, so the charge cannot be matched to a shipment");
  assert.equal(sheet?.rows[2]?.[FIELDS.length], "Check: Date incurred 2027-01-05 is in the future");
  assert.equal(sheet?.protection?.sheet, true);
  assert.equal(sheet?.dataValidations?.length, 7);
  assert.equal(sheet?.cells?.get(`1,${col("bol")}`)?.style?.protection?.locked ?? true, true);

  // Checking the marked copy again gives the same answer, and a clean result wipes the marks.
  const again = await readWorkbook(marked);
  assert.deepEqual(check(again.rows).problems, problems);
  const wiped = (await open(await again.annotate([]))).sheets[0];
  assert.equal(wiped?.rows[1]?.[FIELDS.length] ?? null, null);
  assert.equal(wiped?.cells?.get(`1,${col("bol")}`)?.style?.fill, undefined);
});

test("columns are found by title, in any order, with extra ones ignored", async () => {
  const order = ["Notes to self", ...[...FIELDS].reverse().map((field) => TITLES[field].toUpperCase())];
  const values = ["hi", ...[...FIELDS].reverse().map((field) => raw(2).values[field] ?? "")];
  const bytes = await writeXlsx({ sheets: [{ name: "charges", rows: [order, values] }] });
  const filled = await readWorkbook(bytes);
  assert.equal(check(filled.rows).charges.length, 1);
  const sheet = (await open(await filled.annotate([{ severity: "error", line: 2, field: "bol", message: "why" }]))).sheets[0];
  assert.equal(sheet?.rows[0]?.[12], "What to fix");
  assert.equal(sheet?.rows[1]?.[12], "why");
  assert.equal(sheet?.rows[1]?.[0], "hi");
});

test("files that are not a filled-in template are refused", async () => {
  const refuse = (bytes: Uint8Array, reason: RegExp) => assert.rejects(readWorkbook(bytes), (error) => error instanceof InputError && reason.test(error.message));
  await refuse(Buffer.from("site,bol\n"), /does not open as an Excel workbook/);
  await refuse(Buffer.from("d0cf11e0a1b11ae1", "hex"), /old \.xls file or has a password/);
  await refuse(await makeTemplate(book, [], 5), /no rows filled in/);
  await refuse(await writeXlsx({ sheets: [{ name: "Other", rows: [["a"]] }] }), /no sheet named Charges/);
  await refuse(await writeXlsx({ sheets: [{ name: "Charges", rows: [["BOL number", "BOL number"]] }] }), /"Ship-from site" is missing[\s\S]*"BOL number" is there twice/);
  const whole = await makeTemplate(book, [], 5);
  await refuse(whole.slice(0, whole.length / 2), /does not open/);
});
