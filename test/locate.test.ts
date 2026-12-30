import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { describeFound, describeLayout, find, show } from "../src/locate.ts";
import { orders } from "./helpers.ts";

const order = readFileSync(new URL("../examples/order.idoc", import.meta.url), "utf8");
const brief = (found: ReturnType<typeof find>) => found.map(({ line, segment, field, value }) => `${line} ${segment}.${field} ${value}`);

test("says where a value is and what it belongs to", () => {
  const [amount, ...rest] = find(orders, order, "85");
  assert.deepEqual(rest, []);
  assert.ok(amount);
  assert.equal(describeFound(amount), [
    'line 5  E1EDP05.BETRG  columns 151-168  "85.00"',
    "  Amount",
    "  in IDoc 0000000000123456 > E1EDP01 on line 4 (POSEX 000010) > E1EDP05 on line 5 (KSCHL ZLFT)",
  ].join("\n"));
  assert.equal(order.split("\r\n")[4]?.slice(amount.from - 1, amount.to).trim(), "85.00");
});

test("matches numbers by value, keys without their padding, and dates either way", () => {
  assert.deepEqual(brief(find(orders, order, "3")), ["6 E1EDP01.MENGE 3.000"]);
  assert.deepEqual(brief(find(orders, order, "4711")), ["4 E1EDP01.MATNR 000000000000004711"]);
  assert.deepEqual(brief(find(orders, order, "2026-12-14")), ["1 EDI_DC40.CREDAT 20261214"]);
  assert.deepEqual(brief(find(orders, order, "zdet")), ["7 E1EDP05.KSCHL ZDET"]);
});

test("falls back to part of a value, and says so", () => {
  const [found] = find(orders, order, "surch");
  assert.equal(found?.value, "Fuel surcharge");
  assert.equal(found?.partial, true);
  assert.deepEqual(find(orders, order, "not there"), []);
  assert.throws(() => find(orders, order, " "), /nothing to search/);
});

test("counts bytes as well when accents make them differ", () => {
  const [amount] = find(orders, order, "150");
  assert.ok(amount?.bytes);
  const line = Buffer.from(order.split("\r\n")[6] ?? "", "utf8");
  assert.equal(line.subarray(amount.bytes.from - 1, amount.bytes.to).toString().trim(), "150.00");
  assert.equal(find(orders, order, "42.10")[0]?.bytes, undefined);
});

test("reads a field by path, with filters", () => {
  assert.deepEqual(brief(show(orders, order, "E1EDP05.BETRG")), ["5 E1EDP05.BETRG 85.00", "7 E1EDP05.BETRG 150.00"]);
  assert.deepEqual(brief(show(orders, order, "e1edp05[kschl=ZDET][alckz=+].betrg")), ["7 E1EDP05.BETRG 150.00"]);
  assert.deepEqual(brief(show(orders, order, "E2EDP05001[KSCHL=ZLFT].BETRG")), ["5 E1EDP05.BETRG 85.00"]);
  assert.deepEqual(brief(show(orders, order, "EDI_DC40.MESTYP")), ["1 EDI_DC40.MESTYP ORDERS"]);
  assert.deepEqual(show(orders, order, "E1EDP05[KSCHL=NONE].BETRG"), []);
  assert.throws(() => show(orders, order, "E1EDP05"), /not a path/);
  assert.throws(() => show(orders, order, "E1XXX.A"), /not in the ORDERS05 layout/);
  assert.throws(() => show(orders, order, "E1EDP05.NOPE"), /has no field NOPE; it has ALCKZ/);
});

test("still finds a value in a segment the layout does not have", () => {
  const strange = order.replace(/E1EDK05   /, "Z2MYSEG000");
  const [found] = find(orders, strange, "42.10");
  assert.equal(found?.field, undefined);
  assert.equal(found?.segment, "Z2MYSEG000");
  assert.equal(found?.from, 151);
});

test("a parent number that points at itself does not loop", () => {
  const lines = order.split("\r\n");
  lines[4] = `${lines[4]?.slice(0, 55)}${lines[4]?.slice(49, 55)}${lines[4]?.slice(61)}`;
  assert.equal(find(orders, lines.join("\r\n"), "85").length, 1);
});

test("lists positions both ways people count them", () => {
  assert.match(describeLayout(orders), /BETRG +18 {2}88-105 +151-168 +Amount/);
});
