/** Rebuilds the example input files. Everything in them is invented. */
import { writeFileSync } from "node:fs";
import { openXlsx, saveXlsx } from "hucre/xlsx";
import { type Charge, FIELDS, loadChargeBook } from "../src/charges.ts";
import { loadPartners } from "../src/convert.ts";
import { type Idoc, writeFlat } from "../src/flat.ts";
import { builtInLayout } from "../src/layout.ts";
import { makeTemplate } from "../src/workbook.ts";

const here = (name: string): URL => new URL(name, import.meta.url);

const row = (site: string, bol: string, carrier: string, reference: string, codeAsWritten: string, quantity: string, unitRate: string, amount: string, incurredOn: string, note = ""): Charge =>
  ({ site, bol, carrier, reference, code: "", codeAsWritten, quantity, unitRate, amount, currency: "USD", incurredOn, note });

const good = [
  row("FID-01", "BOL-2026-1201", "PUFFIN FREIGHT", "0000481516-01", "D01", "4", "75.00", "300.00", "2026-12-14", "Held at door 3"),
  row("FID-01", "BOL-2026-1201", "PUFFIN FREIGHT", "0000481516-02", "Ferry wait", "2.5", "95.00", "237.50", "2026-12-14"),
  row("FID-01", "BOL-2026-1207", "KELP CARTAGE", "KC-88213409511234567890", "D01", "18", "46.00", "828.00", "2026-12-16"),
  row("ORC-01", "0070012", "PUFFIN FREIGHT", "0000481533-01", "AC-SAILING-MISS", "1", "240.00", "240.00", "2026-12-17", "Next boat was full"),
];

const bad = [
  row("FID-01", "BOL-2026-1201", "PUFFIN FREIGHT", "0000481516-01", "D01", "4", "75.00", "300.00", "2026-12-14"),
  row("FID-01", "", "PUFFIN FREIGHT", "0000481516-02", "FERRY WAIT", "2.5", "95.00", "237.50", "2026-12-14"),
  row("FID-01", "BOL-2026-1207", "KELP CARTAGE", "KC-88213409", "LIFTGATE", "1", "85.00", "85.00", "2026-12-16"),
  row("ORC-01", "BOL-2026-1209", "PUFFIN FREIGHT", "0000481533-01", "DETENTION", "3", "75.00", "250.00", "2026-12-17"),
  row("FID-01", "BOL-2026-1201", "PUFFIN FREIGHT", "0000481516-01", "DETENTION", "4", "75.00", "300.00", "2026-12-14"),
  row("ORC-01", "BOL-2026-1209", "KELP CARTAGE", "KC-88213410", "DRAYAGE", "6", "46.00", "276.00", "2026-12-17"),
];

const book = loadChargeBook();
writeFileSync(here("charges.xlsx"), await makeTemplate(book, good, 100));

// A BOL number typed into a cell that is not text: Excel drops the zeros before anyone can see them.
const messy = await openXlsx(await makeTemplate(book, bad, 100), { readStyles: true });
const sheet = messy.sheets[0];
if (!sheet) throw new Error("no sheet");
sheet.cells?.set(`4,${FIELDS.indexOf("bol")}`, { value: 70012, type: "number", style: { protection: { locked: false } } });
(sheet.rows[4] ?? [])[FIELDS.indexOf("bol")] = 70012;
writeFileSync(here("charges-with-mistakes.xlsx"), await saveXlsx(messy));

const orders = builtInLayout("orders05-part");
const condition = (name: string, KSCHL: string, KOTXT: string, BETRG: string) => ({ name, fields: { ALCKZ: "+", KSCHL, KOTXT, BETRG }, children: [] });
const order: Idoc = {
  control: { TABNAM: "EDI_DC40", ...loadPartners(), DOCNUM: "0000000000123456", DIRECT: "2", IDOCTYP: "ORDERS05", MESTYP: "ORDERS", CREDAT: "20261214", CRETIM: "081500" },
  segments: [
    { name: "E1EDK01", fields: { CURCY: "USD", BELNR: "PO-7781" }, children: [] },
    condition("E1EDK05", "ZFUE", "Fuel surcharge", "42.10"),
    { name: "E1EDP01", fields: { POSEX: "000010", MENGE: "12.000", VPREI: "8.40", MATNR: "000000000000004711" }, children: [condition("E1EDP05", "ZLFT", "Liftgate", "85.00")] },
    { name: "E1EDP01", fields: { POSEX: "000020", MENGE: "3.000", VPREI: "110.00", MATNR: "000000000000004712" }, children: [condition("E1EDP05", "ZDET", "Détention, 2 h", "150.00")] },
  ],
};
writeFileSync(here("order.idoc"), writeFlat(orders, [order]));
