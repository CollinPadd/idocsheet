import assert from "node:assert/strict";
import { test } from "node:test";
import { isDate, parseChargeBook, toJson } from "../src/charges.ts";
import { book, charges, check, messages, raw } from "./helpers.ts";

const refused = (values: Parameters<typeof raw>[1], expected: RegExp): void => {
  const { charges: ready, problems } = check([raw(2, values)]);
  assert.equal(ready.length, 0, `accepted ${JSON.stringify(values)}`);
  assert.match(messages(problems), expected);
};

test("a good row comes out in one form", () => {
  assert.deepEqual(charges([raw(2, { site: "fid-01", carrier: "puffin  freight", code: "detention - Delivery", quantity: "2.0", unitRate: "75", amount: "150" })]), [{
    site: "FID-01", bol: "BOL-1", carrier: "PUFFIN FREIGHT", reference: "REF-2", code: "AC-DETENTION", codeAsWritten: "detention - Delivery",
    quantity: "2", unitRate: "75.00", amount: "150.00", currency: "USD", incurredOn: "2026-12-14", note: "",
  }]);
});

test("every missing value is reported, and none for the note", () => {
  const { problems } = check([{ line: 2, values: {} }]);
  assert.deepEqual(problems.map(({ field }) => field).sort(), ["amount", "bol", "carrier", "code", "currency", "incurredOn", "quantity", "reference", "site", "unitRate"]);
  assert.match(messages(problems), /BOL number is missing, so the charge cannot be matched/);
});

test("bad values are refused with a reason", () => {
  refused({ site: "XXX-99" }, /not in the site list/);
  refused({ code: "LIFTGATE" }, /"LIFTGATE" is not known/);
  refused({ currency: "EUR" }, /"EUR" is not accepted; use USD/);
  refused({ quantity: "1,5" }, /not a plain number/);
  refused({ amount: "$150" }, /not a plain number/);
  refused({ amount: "150.00-" }, /negative; credits are not handled/);
  refused({ quantity: "0" }, /is zero/);
  refused({ amount: "150.001" }, /3 decimal places; the most allowed is 2/);
  refused({ unitRate: "75.12345" }, /5 decimal places/);
  refused({ unitRate: "100000000000" }, /too large/);
  refused({ amount: "155" }, /Amount billed is 155\.00, but 2 x 75\.00 is 150\.00/);
  refused({ note: "x".repeat(71) }, /71 characters; the limit is 70/);
  refused({ bol: "B".repeat(36) }, /36 characters; the limit is 35/);
  refused({ note: "one\ntwo" }, /line break or hidden character/);
  refused({ note: "\ud800" }, /hidden character/);
});

test("dates must be real and unambiguous", () => {
  for (const text of ["12/20/2026", "2026-02-30", "2026-13-01", "20261220", "2026-1-2", "0001-01-01", "tomorrow"]) assert.equal(isDate(text), false, text);
  assert.equal(isDate("2028-02-29"), true);
  refused({ incurredOn: "2026-02-30" }, /not a date/);
  const { charges: ready, problems } = check([raw(2, { incurredOn: "2027-12-14" })]);
  assert.equal(ready.length, 1);
  assert.equal(problems[0]?.severity, "warning");
});

test("a repeated carrier reference stops every copy", () => {
  const { charges: ready, problems } = check([raw(2, { reference: "a-1" }), raw(3), raw(4, { reference: "A-1", amount: "75", quantity: "1" })]);
  assert.deepEqual(ready.map(({ reference }) => reference), ["REF-3"]);
  assert.equal(messages(problems), '2: Carrier reference "A-1" is also on row 4; one of them is a duplicate\n4: Carrier reference "A-1" is also on row 2; one of them is a duplicate');
});

test("a duplicate is caught even when the first copy has another mistake", () => {
  assert.equal(check([raw(2, { reference: "A", site: "?" }), raw(3, { reference: "A" })]).charges.length, 0);
});

test("two carriers may use the same reference and the same code for different things", () => {
  const [first, second] = charges([raw(2, { reference: "7", code: "D01" }), raw(3, { reference: "7", code: "D01", carrier: "Kelp Cartage" })]);
  assert.equal(first?.code, "AC-DETENTION");
  assert.equal(second?.code, "LH-DRAY");
});

test("the same charge under a second reference is only a warning", () => {
  const { charges: ready, problems } = check([raw(2), raw(3)]);
  assert.equal(ready.length, 2);
  assert.match(messages(problems), /3: Looks like row 2 billed again/);
  assert.equal(problems[0]?.severity, "warning");
});

test("fifty thousand copies of one reference are handled quickly", () => {
  const started = performance.now();
  const { problems } = check(Array.from({ length: 50_000 }, (_, index) => raw(index + 2, { reference: "SAME" })));
  assert.equal(problems.length, 50_000);
  assert.ok(performance.now() - started < 10_000);
});

test("the charge book refuses to be ambiguous", () => {
  const with_ = (aliases: string[], carriers: unknown[] = []): string => JSON.stringify({
    sites: [], currencies: [], carriers,
    codes: [{ code: "A", unit: "hour", description: "", aliases }, { code: "B", unit: "hour", description: "", aliases: ["x y"] }],
  });
  assert.throws(() => parseChargeBook(with_(["X-Y"])), /points to both/);
  assert.throws(() => parseChargeBook(with_(["--"])), /no letters or digits/);
  assert.throws(() => parseChargeBook(with_([], [{ carrier: "C", aliases: [{ written: "Q", code: "NOPE" }] }])), /not a listed code/);
  assert.equal(book.resolve("ANYONE", "toString"), undefined);
});

test("the JSON keeps every value as text", () => {
  const json = toJson(charges([raw(2, { bol: "0070012" })]), "sheet.xlsx");
  const { format, charges: [charge] } = JSON.parse(json);
  assert.equal(format, "idocsheet.charges/1");
  assert.equal(charge.bol, "0070012");
  assert.ok(Object.values(charge).every((value) => typeof value === "string"));
});
