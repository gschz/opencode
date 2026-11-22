---
name: google-docs-formatting
description: Trigger: editing or creating Google Docs content via the google-docs MCP. Apply the standard academic format (Calibri 12, black, NORMAL_TEXT, justified) to every edit.
---

## Activation Contract

Load this skill before any Google Docs MCP write: inserting, replacing, appending, or formatting content in a document (`appendMarkdown`, `replaceRangeWithMarkdown`, `replaceDocumentWithMarkdown`, `insertText`, `applyTextStyle`, `applyParagraphStyle`, `insertTableWithData`).

## Hard Rules

- Font **Calibri 12 pt**, color **black `#000000`**, for all text — including tables and code blocks.
- Paragraph style **`NORMAL_TEXT` only**. NEVER leave `HEADING_1`/`HEADING_2`/`HEADING_3` on any paragraph.
- Section headings stay `NORMAL_TEXT` + **bold**, sentence case.
- Body paragraphs **JUSTIFIED**; table cells and code blocks **START**.
- No bold text in body paragraphs.
- Line spacing **1.5** for body paragraphs. If the tool does not expose `lineSpacing`, leave as-is and report the limitation.
- Paragraph spacing **6 pt above / 6 pt below** each body paragraph.
- Code blocks: single-cell table, Calibri 12, not bold, `NORMAL_TEXT`.
- Lists: plain justified paragraphs or proper Docs bullets — never a heading style or large bold text.
- `applyParagraphStyle` on a wide range affects only the FIRST paragraph. Apply it per paragraph.

## Decision Gates

| Situation | Action |
|-----------|--------|
| Simple structured text | `appendMarkdown` / `replaceRangeWithMarkdown`, then force format |
| Full-body rewrite | `replaceDocumentWithMarkdown`, then force format |
| Code or preformatted snippet | Single-cell table via `insertTableWithData` |
| Tabular data | `insertTableWithData`, `hasHeaderRow: true` |
| Need paragraph/cell indices | `readDocument(format: "json")` first |

## Execution Steps

1. `readDocument({ documentId, format: "json" })` to get body and indices.
2. Insert content (`appendMarkdown`, `replaceRangeWithMarkdown`, or `insertTableWithData`). Markdown `#` lines become heading styles — expect to fix them.
3. `findElement({ documentId, elementType: "paragraph" })` to enumerate every paragraph index.
4. `applyTextStyle` over the inserted range: `{ fontFamily: "Calibri", fontSize: 12, foregroundColor: "#000000", bold: false }`.
5. For EACH paragraph, `applyParagraphStyle` with the index: `{ namedStyleType: "NORMAL_TEXT", alignment: "JUSTIFIED", spaceAbove: 6, spaceBelow: 6 }`.
6. Re-apply bold ONLY to heading paragraphs (keep `NORMAL_TEXT` + `JUSTIFIED`).
7. For tables: `listDocumentTables` then `getTableStructure`, style each cell — header row centered + bold, body START, all Calibri 12.
8. Re-read and verify: no `HEADING_*` styles, no bold body text, Calibri 12 black everywhere.

## Output Contract

Report: document ID edited, what was inserted, verification result of each checklist item (headings / bold body / font / alignment / tables), and any limitation (e.g. line spacing not exposed).

## References

- `references/mcp-tool-reference.md` — exact google-docs MCP tool names and parameters used above.
- `references/example-edit.md` — worked example of a heading + body + code block edit.
