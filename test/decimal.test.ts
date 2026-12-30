import assert from "node:assert/strict";
import { test } from "node:test";
import { type Decimal, equal, formatDecimal, multiply, parseDecimal, places, round } from "../src/decimal.ts";

const d = (text: string): Decimal => parseDecimal(text) ?? assert.fail(`${text} was refused`);

test("reads plain numbers, and SAP's minus sign at the end", () => {
  for (const [text, shown] of [["75.00", "75"], ["75.50-", "-75.5"], ["-75.50", "-75.5"], ["000075.00", "75"], ["+3", "3"], ["0.0", "0"]] as const) {
    assert.equal(formatDecimal(d(text)), shown, text);
  }
});

test("refuses anything it would have to guess at", () => {
  for (const text of ["", " ", "1,234.50", "1.234,50", "$5", "1e3", ".5", "5.", "-5-", "--5", "0x10", "٣", "NaN", "Infinity", "1 000", "5\n", "9".repeat(60)]) {
    assert.equal(parseDecimal(text), undefined, JSON.stringify(text));
  }
});

test("arithmetic is exact where floating point is not", () => {
  assert.notEqual(1.1 * 3, 3.3);
  assert.ok(equal(multiply(d("1.1"), d("3")), d("3.3")));
  assert.equal(formatDecimal(round(d("1.005"), 2), 2), "1.01");
  assert.equal(formatDecimal(round(d("-1.005"), 2), 2), "-1.01");
  assert.equal(formatDecimal(round(d("1.0049"), 2), 2), "1.00");
  assert.equal(formatDecimal(multiply(d("99999999999.9999"), d("99999999999.9999"))), "9999999999999980000000.00000001");
});

test("counts only the places that matter", () => {
  assert.equal(places(d("1.500")), 1);
  assert.equal(places(d("100")), 0);
  assert.equal(places(d("0.0001")), 4);
});
