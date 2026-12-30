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
