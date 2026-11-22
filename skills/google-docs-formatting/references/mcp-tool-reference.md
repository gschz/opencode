# google-docs MCP tool reference (formatting-relevant)

All tools take `documentId` (the string between `/d/` and `/edit` in the Docs URL).

## Read / locate

- `readDocument({ documentId, format })` — `format`: `"text"` (plain), `"json"` (full structure with indices), `"markdown"` (experimental).
- `getDocumentInfo({ documentId })` — name, owner, sharing.
- `findElement({ documentId, elementType })` — `elementType`: `"paragraph"` or `"table"`. Returns index ranges.
- `findSectionsByHeading({ documentId, headings })` — locate sections by heading text.

## Insert / replace

- `appendMarkdown({ documentId, markdown, addNewlineIfNeeded?, firstHeadingAsTitle? })` — append formatted markdown at end. **`#` lines become HEADING styles.**
- `replaceRangeWithMarkdown({ documentId, startIndex, endIndex, markdown })` — replace a 1-based range.
- `replaceDocumentWithMarkdown({ documentId, markdown, preserveTitle?, firstHeadingAsTitle? })` — replace whole body.
- `appendText({ documentId, text, addNewlineIfNeeded? })` — plain text only.
- `insertText({ documentId, text, index })` — plain text at a 1-based index.
- `findAndReplace({ documentId, findText, replaceText, matchCase? })` — bulk text replace.

## Style

- `applyTextStyle({ documentId, target, style })`
  - `target`: `{ startIndex, endIndex }` or `{ textToFind, matchInstance? }`
  - `style`: `{ bold?, italic?, underline?, strikethrough?, fontSize?, fontFamily?, foregroundColor?, backgroundColor?, linkUrl? }`
  - Standard call: `{ fontFamily: "Calibri", fontSize: 12, foregroundColor: "#000000", bold: false }`
- `applyParagraphStyle({ documentId, target, style })`
  - `target`: `{ startIndex, endIndex }`, `{ textToFind, matchInstance? }`, or `{ indexWithinParagraph }`
  - `style`: `{ alignment?, indentStart?, indentEnd?, spaceAbove?, spaceBelow?, namedStyleType?, keepWithNext? }`
  - `alignment`: `"START" | "END" | "CENTER" | "JUSTIFIED"`
  - `namedStyleType`: `"NORMAL_TEXT" | "TITLE" | "SUBTITLE" | "HEADING_1..6"`
  - **A wide start/end range styles only the first paragraph — call per paragraph, or use `indexWithinParagraph`.**

## Tables

- `insertTableWithData({ documentId, data, index, hasHeaderRow? })` — 2D array; `index` is 1-based.
- `listDocumentTables({ documentId })` — returns MCP table IDs like `"table:body:0"`.
- `getTableStructure({ documentId, tableId })` — rows, columns, cell text and indices.
- `updateTableCellStyle({ documentId, tableId, rowStart, rowEnd, columnStart, columnEnd, ... })` — background, padding, alignment.
- `updateTableRowStyle({ documentId, tableId, rowIndices, minRowHeightPt?, pinnedHeaderRowsCount? })`.

## Notes

- Indices are 1-based; use `readDocument(format: "json")` to find them.
- There is no direct `lineSpacing` parameter in `applyParagraphStyle` — if 1.5 spacing is required and unexposed, leave as-is and report it.
