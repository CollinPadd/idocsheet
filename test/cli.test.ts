import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { steps } from "../examples/run.ts";
import { main } from "../src/cli.ts";

const folder = mkdtempSync(join(tmpdir(), "idocsheet-test-"));
after(() => rmSync(folder, { recursive: true, force: true }));
const at = (name: string): string => join(folder, name);
const example = (name: string): string => fileURLToPath(new URL(`../examples/${name}`, import.meta.url));

async function run(...args: string[]): Promise<{ code: number; text: string }> {
  const lines: string[] = [];
  const keep = (text: string): void => void lines.push(text);
  return { code: await main(args, keep, keep), text: lines.join("\n") };
}

test("the README shows what the commands really print", async () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  for (const [command, step] of steps) {
    const output = await step();
    assert.ok(readme.includes(output), `the README does not show this for ${command}:\n${output}`);
  }
});

test("Excel to IDoc to Excel to JSON gives the same charges by both routes", async () => {
  for (const kind of ["idoc", "xml"]) {
    assert.equal((await run("to-idoc", example("charges.xlsx"), at(`a.${kind}`))).code, 0);
    assert.equal((await run("from-idoc", at(`a.${kind}`), at(`${kind}.xlsx`))).code, 0);
    assert.equal((await run("to-json", at(`${kind}.xlsx`), at(`${kind}.json`))).code, 0);
  }
  assert.equal((await run("to-json", example("charges.xlsx"), at("direct.json"))).code, 0);
  const charges = (name: string): unknown => JSON.parse(readFileSync(at(name), "utf8")).charges;
  assert.deepEqual(charges("idoc.json"), charges("direct.json"));
  assert.deepEqual(charges("xml.json"), charges("direct.json"));
});

test("a sheet with mistakes writes no IDoc, and the input is never changed", async () => {
  copyFileSync(example("charges-with-mistakes.xlsx"), at("bad.xlsx"));
  const { code, text } = await run("to-idoc", at("bad.xlsx"), at("bad.idoc"));
  assert.equal(code, 1);
  assert.match(text, /Nothing was written/);
  assert.equal(existsSync(at("bad.idoc")), false);
  assert.equal((await run("check", at("bad.xlsx"))).code, 1);
  assert.ok(existsSync(at("bad.checked.xlsx")));
  assert.match((await run("check", at("bad.xlsx"), "--out", at("bad.xlsx"), "--force")).text, /is the input file/);
  assert.deepEqual(readFileSync(at("bad.xlsx")), readFileSync(example("charges-with-mistakes.xlsx")));
});

test("an existing file is kept unless --force is given", async () => {
  writeFileSync(at("mine.xlsx"), "mine");
  const { code, text } = await run("template", at("mine.xlsx"));
  assert.equal(code, 2);
  assert.match(text, /already exists/);
  assert.equal(readFileSync(at("mine.xlsx"), "utf8"), "mine");
  assert.equal((await run("template", at("mine.xlsx"), "--force")).code, 0);
});

test("a charge billed in an earlier file is refused, whatever form that file has", async () => {
  const sheet = example("charges.xlsx");
  copyFileSync(sheet, at("december.xlsx"));
  assert.equal((await run("to-json", sheet, at("december.json"))).code, 0);
  assert.equal((await run("to-idoc", sheet, at("december.idoc"))).code, 0);
  assert.equal((await run("to-idoc", sheet, at("december.xml"))).code, 0);
  for (const [name, place] of [["december.xlsx", "row 2"], ["december.json", "charge 1"], ["december.idoc", "line 3"], ["december.xml", "charge 1"]] as const) {
    const { code, text } = await run("to-idoc", sheet, at("january.idoc"), "--billed", at(name));
    assert.equal(code, 1, name);
    assert.ok(text.includes(`row 2: Carrier reference "0000481516-01" was already billed in ${name}, ${place}`), text);
    assert.equal(existsSync(at("january.idoc")), false);
  }
  const { code, text } = await run("check", sheet, "--out", at("january.checked.xlsx"), "--billed", at("december.json"));
  assert.equal(code, 1);
  assert.match(text, /4 rows: 0 ready, 4 to fix/);
});

test("several earlier files can be given, and only their own charges are refused", async () => {
  const { charges, ...rest } = JSON.parse(readFileSync(at("december.json"), "utf8"));
  const write = (name: string, part: unknown): void => writeFileSync(at(name), JSON.stringify({ ...rest, charges: part }));
  write("one.json", [charges[0]]);
  write("two.json", [{ ...charges[1], reference: ` ${charges[1].reference.toLowerCase()} `, carrier: charges[1].carrier.toLowerCase() }]);
  write("other.json", [{ ...charges[2], carrier: "SOMEONE ELSE" }]);
  const { code, text } = await run("check", example("charges.xlsx"), "--out", at("several.xlsx"), "--billed", at("one.json"), "--billed", at("two.json"), "--billed", at("other.json"));
  assert.equal(code, 1);
  assert.match(text, /billed in one\.json/);
  assert.match(text, /billed in two\.json/);
  assert.doesNotMatch(text, /other\.json/);
  assert.match(text, /4 rows: 2 ready, 2 to fix/);
  assert.equal((await run("to-idoc", example("charges.xlsx"), at("fine.idoc"), "--billed", at("other.json"))).code, 0);
});

test("an earlier file that cannot be compared stops the run", async () => {
  const sheet = example("charges.xlsx");
  const december = readFileSync(at("december.json"), "utf8");
  writeFileSync(at("newer.json"), december.replace("idocsheet.charges/1", "idocsheet.charges/2"));
  writeFileSync(at("blank.json"), december.replace('"0000481516-01"', '" "'));
  writeFileSync(at("none-in-it.json"), JSON.stringify({ ...JSON.parse(december), charges: [] }));
  for (const [name, expected] of [
    ["missing.json", /no such file/],
    ["newer.json", /idocsheet\.charges\/1/],
    ["blank.json", /blank\.json, charge 1: no usable carrier reference/],
    ["none-in-it.json", /none-in-it\.json: there are no charges/],
  ] as const) {
    const { code, text } = await run("to-idoc", sheet, at("stopped.idoc"), "--billed", at(name));
    assert.equal(code, 2, name);
    assert.match(text, expected);
  }
  assert.match((await run("to-idoc", sheet, at("stopped.idoc"), "--billed", sheet)).text, /both the input and a --billed file/);
  const kept = await run("to-idoc", example("charges.xlsx"), at("other.json"), "--force", "--billed", at("other.json"));
  assert.equal(kept.code, 2);
  assert.match(kept.text, /is a --billed file/);
  assert.match((await run("layout", "--billed", at("december.json"))).text, /layout does not use --billed/);
  assert.equal(existsSync(at("stopped.idoc")), false);
});

test("wrong usage gets a sentence, not a stack trace", async () => {
  for (const [args, expected] of [
    [[], /Exit codes/],
    [["fly"], /unknown command fly/],
    [["check"], /needs 1 argument/],
    [["check", at("none.xlsx")], /no such file/],
    [["check", "--nope"], /Unknown option/],
    [["to-idoc", example("charges.xlsx"), at("x.idoc"), "--first", "1.5"], /whole number above zero/],
    [["find", example("order.idoc"), "1", "--layout", at("none.json")], /no such file/],
    [["from-idoc", example("order.idoc"), at("x.xlsx")], /layout is for ZFRTCHG01/],
  ] as const) {
    const { code, text } = await run(...args);
    assert.equal(code, 2, args.join(" "));
    assert.match(text, expected);
    assert.doesNotMatch(text, /\n\s+at /);
  }
  assert.equal((await run("find", example("order.idoc"), "zzz", "--layout", "orders05-part")).code, 1);
  assert.equal((await run("--help")).code, 0);
});
