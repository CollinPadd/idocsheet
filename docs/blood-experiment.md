# Side experiment: the locator in Blood

**Status: planned, not started.** Nothing in idocsheet depends on it.

[Blood](https://github.com/anomalyco/blood) is a programming language first released in December 2026. Its authors call it early pre-alpha and say not to use it in production. The question here is small: **can it rebuild one real tool, and can we prove the result is right?**

## Why the locator

`find` and `show` take a text file and print a few lines. They need no database, network or Excel. The TypeScript version has tests and is about 500 lines with the code it relies on, so there is a working answer to compare against.

## What to build

A command-line program that does only this:

```
find <file.idoc> <value> [--layout <name>]
show <file.idoc> <SEGMENT[FIELD=value].FIELD> [--layout <name>]
```

It reads the same files in [layouts/](../layouts). Excel, XML and writing IDocs stay out.

## How it is judged

[tripgate](https://github.com/CollinPadd/tripgate) records what the TypeScript version prints, then checks that the Blood version prints exactly the same and exits with the same code. The recordings should cover:

- every `find` and `show` example in the README
- a value that isn't there, and one that appears several times
- a file with accented letters and one with an emoji
- damaged files: cut off, wrong parent number, unknown segment

Then plant bugs, such as a position off by one, and confirm the recordings catch them.

## Where it will probably go wrong

- **Characters and bytes.** The locator reports both. JavaScript counts an emoji as two characters, and Blood's text is UTF-8, so the counts have to be matched on purpose.
- **The language.** It can still produce wrong results. Run the tests both on its VM and as native code, and compare the two.
- **Windows.** Support is experimental. Use Linux if it gets in the way.

## When to stop

First, write a program that opens `examples/order.idoc` and prints columns 151 to 168 of line 7. If that is a struggle, write down why and stop. That is a result too.

If it all works, record here what matched, what didn't, the Blood version, and what was awkward. The TypeScript version stays the real one either way.
