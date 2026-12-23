# Sheet

Cells are named like `A1`, `BC20`: columns `A` to `ZZ`, rows from 1 up. Column letters and function names in formulas may be in either case.

## Methods

- `set(cell, text)`: the text a person types. `''` clears the cell. Text that starts with `=` is a formula. Other text that JavaScript's `Number()` turns into a finite number, and that is not only spaces, is that number. Anything else is text.
- `text(cell)`: the text as typed, `''` for an empty cell. Only the methods below change it.
- `get(cell)`: the value: a number, a string, `true` or `false`, `null` for an empty cell, or an error as a string such as `'#REF!'`. A formula whose result is an empty cell, as in `=A1` or `=IF(1,A1,2)`, gives `0`.
- `insertRow(n)`: a new empty row n; rows n and below move down.
- `deleteRow(n)`: row n goes; the rows below move up.
- `copy(from, to)`: puts the content of one cell in another, clearing it when `from` is empty.

## Formulas

- Numbers (`2`, `0.5`), text in double quotes (`"a"`, no escapes), cells, `( )`, and spaces between parts.
- Operators, from weakest to strongest: `= <> < > <= >=`, then `&`, then `+ -`, then `* /`, then a `-` in front. Operators of the same strength go from left to right.
- `+ - * /` and a `-` in front want numbers. An empty cell counts as 0. Text, `true` and `false` give `#VALUE!`, also text that looks like a number. Dividing by 0 gives `#DIV/0!`.
- `&` joins text. Numbers are written as JavaScript does, `true` and `false` as `TRUE` and `FALSE`, an empty cell as nothing.
- Comparisons give `true` or `false`. They compare two numbers, two texts (as JavaScript does), or two of `true` and `false` (false is the smaller). An empty cell counts as 0 against a number, as `""` against text, as `false` against `true` or `false`, and equals another empty cell. Any other pair gives `#VALUE!`.
- `SUM`, `MIN`, `MAX`, `COUNT` take one or more arguments. A range (`A1:B3`, always from its top left to its bottom right) or a single cell gives only its numbers; its text, `true`, `false` and empty cells are skipped. Any other argument must be a number, or the result is `#VALUE!`. Without any numbers all four give 0. A range anywhere else than as an argument of these four is `#ERROR!`.
- `IF(condition, then, else)`: the condition is `true`, `false`, or a number (0 or an empty cell is false); text gives `#VALUE!`. Only the chosen side is worked out: an error in the other does not matter.

## Errors

- An error in anything that is used becomes the result. With more than one, the first from left to right wins (in a range: row by row, each from left to right).
- `#ERROR!`: the formula cannot be read, or a function has the wrong number of arguments. `#NAME?`: an unknown function, in a formula that can otherwise be read; like other errors it counts only where that part is worked out.
- `#CYCLE!`: the value of every cell that is on a loop. Every cell a formula mentions counts for this, also in the side that `IF` does not choose. A cell that is not on the loop itself gets this error only by using one that is.

## Moving things

- `insertRow` and `deleteRow` change every formula so that it still points at the same content. This goes for references with `$` too. A reference to the deleted row becomes `#REF!`. A range grows when a row is inserted inside it (after its first row, up to and including its last row), shrinks when one of its rows is deleted, and becomes `#REF!` as a whole when its only row is deleted.
- `copy` moves the references in a formula by the same distance as the cell, except for a column or row with `$` in front (`$A1`, `A$1`, `$A$1`). A reference that would leave the sheet becomes `#REF!`; a range with such an end becomes `#REF!` as a whole.
- `#REF!` can stand in a formula where a cell or range can, and its value is that error.
- Nothing else in the formula's text changes: not spaces, not upper and lower case, not text in quotes. A reference whose place does not change keeps its exact text; one that does change is written in capitals.

## Size

- A column of 20,000 cells that each refer to the one above works.
- Working out a cell does not work out cells it does not depend on.
