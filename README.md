# idocsheet

IDocs are such an antiquated way to add accessorials. I've done them end to end and never understood why we did it that way. In practice it was hard finding the exact location a charge was stored in, and manually referencing the right block. Anyone in the office knows how to use Excel, so this takes a sheet and makes the IDoc, and goes back the other way.

It checks the sheet first and says what is wrong in plain words. It can also find any field in a flat IDoc by name.

IDocs are the text files SAP systems use to swap orders, shipments and charges. The flat kind has no field names in it: a detention charge is simply the 18 characters that start at column 151 of some line, and what it belongs to depends on a number elsewhere in that line. People still count columns by hand to find them.

```console
$ idocsheet find order.idoc 150 --layout orders05-part
line 7  E1EDP05.BETRG  columns 151-168 (bytes 152-169)  "150.00"
  Amount
  in IDoc 0000000000123456 > E1EDP01 on line 6 (POSEX 000020) > E1EDP05 on line 7 (KSCHL ZDET)
```

That is the amount, on order item 20, under condition type `ZDET`. The bytes differ from the columns because the line has an accented letter in it.

You can also ask by name:

```console
$ idocsheet show order.idoc E1EDP05[KSCHL=ZLFT].BETRG --layout orders05-part
line 5  E1EDP05.BETRG  columns 151-168  "85.00"
  Amount
  in IDoc 0000000000123456 > E1EDP01 on line 4 (POSEX 000010) > E1EDP05 on line 5 (KSCHL ZLFT)
```

## Checking a sheet

`idocsheet template` makes a workbook with a locked header, lists to pick sites and charge codes from, and ID columns set to text so Excel keeps the leading zeros. `idocsheet check` reads it back:

```console
$ idocsheet check charges-with-mistakes.xlsx
row 2: Carrier reference "0000481516-01" is also on row 6; one of them is a duplicate
row 3: BOL number is missing, so the charge cannot be matched to a shipment
row 4: Charge code "LIFTGATE" is not known; pick one from the list, or have it added to the charge book
row 5: BOL number was stored as a number, so Excel may have dropped leading zeros or rounded long digits; format the cell as Text and type it again
row 5: Amount billed is 250.00, but 3 x 75.00 is 225.00
row 6: Carrier reference "0000481516-01" is also on row 2; one of them is a duplicate
6 rows: 1 ready, 5 to fix. Wrote charges-with-mistakes.checked.xlsx
```

The `.checked.xlsx` copy has the bad cells in red and the reason at the end of the row, so whoever filled it in can fix it without seeing a terminal. The original file is never changed.

It accepts the carrier's own words. `Detention - Delivery` and `DET` both become `AC-DETENTION`, and one carrier's `D01` can mean something different from another's. That mapping is a data file, [data/charge-book.json](data/charge-book.json).

## Excel to IDoc and back

```console
$ idocsheet to-idoc charges.xlsx charges.idoc
Wrote charges.idoc: 3 IDocs, 4 charges

$ idocsheet show charges.idoc Z1FCCHG[CHGCODE=AC-FERRY-WAIT].CHGAMT
line 4  Z1FCCHG.CHGAMT  columns 189-206  "237.50"
  Amount billed
  in IDoc 0000000000000001 > Z1FCSHP on line 2 (BOLNR BOL-2026-1201, SITE FID-01) > Z1FCCHG on line 4 (CHGREF 0000481516-02, CHGCODE AC-FERRY-WAIT)

$ idocsheet from-idoc charges.idoc back.xlsx
Wrote back.xlsx: 4 charges

$ idocsheet to-json back.xlsx charges.json
Wrote charges.json: 4 charges
```

Name the output `.xml` to get SAP's XML form instead. The JSON is for other systems to import.

## Bills from earlier months

A carrier may bill the same charge again next month. Name the files you sent before, and any charge already in them is refused:

```console
$ idocsheet to-idoc january.xlsx january.idoc --billed november.json --billed december.idoc
```

An earlier file can be a sheet, a flat or XML IDoc, or the JSON from `to-json`. Give the files you actually sent, because every charge in them counts as billed. If one can't be read, or has a charge with no carrier or reference, nothing is written.

## Try it

You need Node 24 or later.

```sh
git clone https://github.com/CollinPadd/idocsheet.git
cd idocsheet
npm ci
npm run example                          # every command on this page
npm run idocsheet -- template my.xlsx    # make your own sheet
npm run idocsheet -- --help
```

## What it is careful about

- **Money is never a floating-point number.** Amounts are exact decimals from the cell to the file. Quantity times rate must equal the amount billed, to the cent.
- **Nothing is cut to fit.** A value longer than its field is refused, because an IDoc has no way to show that it lost its last digits.
- **IDs that Excel has damaged are refused, not repaired.** If `0070012` was typed into a number cell, the zeros are gone and nobody can say how many there were.
- **Repeated bills are caught** by the carrier's own reference, within a file and in the earlier files you name with `--billed`. Without that option, earlier files are not checked. The same charge under a second reference gets a warning, since it can be genuine.
- **SAP's habits are understood:** the minus sign at the end (`75.00-`), zero padding, `00000000` for no date, versioned segment names (`E2EDP05001` for `E1EDP05`), and senders who leave the parent number out.
- **Broken files get a line number.** So do records whose parent is missing or of the wrong kind, and data past the end of the layout.

## Limits

- **No SAP system has read these files.** The output follows the published record layouts, and the tests read it back with this same tool. That does not prove a real system would accept it.
- **The charge segments are invented.** SAP has no standard freight-charge IDoc like this one. `ZFRTCHG01`, `Z1FCSHP` and `Z1FCCHG` would have to be created in SAP, or [the layout file](layouts/freight-charges.json) changed to match segments you already have.
- **The standard order layout is partial.** [orders05-part.json](layouts/orders05-part.json) has five ORDERS05 segments, for the locator. Their lengths come from a public copy of SAP's data dictionary and vary by release. Use the layout your own system prints in transaction `WE60`.
- **It has not been opened in Excel itself.** The workbooks were read by a second library, openpyxl, which found the values, locks, lists and colours in place.
- **A cut-off flat file is not always detectable.** IDocs carry no record count. A file that stops partway through a padded record is refused, but one that stops exactly between two records, or whose trailing spaces were dropped, can look complete. Compare the charge count it prints with the sender's.
- **Credits are refused**, and US dollars are the only currency in the charge book. Whether a BOL number matches a real shipment is for the receiving system to say.
- **`find` and `show` read flat IDocs**, not XML.

This is a small tool, not a rival to the products that do this for a living. For production EDI, look at SAP Integration Suite, SEEBURGER or Cleo; for auditing freight bills, at a freight audit and payment provider. [erpl_idoc](https://duckdb.org/community_extensions/extensions/erpl_idoc) reads IDocs as SQL tables in DuckDB.

## How it is built

| Part | Job |
|---|---|
| [layouts/](layouts) | Every segment and field as data. Positions are worked out from the lengths, never typed in |
| [src/flat.ts](src/flat.ts), [src/xml.ts](src/xml.ts) | Write and read the two IDoc forms |
| [src/locate.ts](src/locate.ts) | `find` and `show` |
| [src/workbook.ts](src/workbook.ts) | The template, the reading and the marking |
| [src/charges.ts](src/charges.ts) | The rules, the same ones for a sheet and an IDoc |

It has two dependencies:

- [hucre](https://github.com/productdevbook/hucre) (MIT) reads and writes the workbooks. ExcelJS is better known, but its last release was in 2023 and `npm audit` reports known vulnerabilities through its own dependencies. hucre is young (first released in March 2026), has no dependencies, is actively maintained and had no known vulnerabilities in December 2026. The version is pinned.
- [caretparse](https://github.com/CollinPadd/caretparse) (Apache-2.0), my own JSON and XML reader, checks the XML and every data file, and reports mistakes by line and column. It is not on npm, so [vendor/](vendor) holds the package built from its commit `4d4c5cb`. That way `npm ci` needs nothing but this repository and npm.

The control and data record layouts (524 and 1,063 characters) were checked field by field against [EDI_DC40](https://www.sapdatasheet.org/abap/tabl/edi_dc40.html) and [EDI_DD40](https://www.sapdatasheet.org/abap/tabl/edi_dd40.html) in that public dictionary, and the control record's lengths against [/n software's documentation](https://cdn.nsoftware.com/help/BI2/xamarin/Type_IDocControlRecord.htm).

All example data is made up.

## License

Apache 2.0.
