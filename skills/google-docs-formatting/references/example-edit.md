# Worked example

Goal: insert a heading, a body paragraph, and a code block into a Google Doc and force the standard format.

## 1. Insert

```js
await tools["google-docs"].appendMarkdown({
  documentId: DOC_ID,
  markdown: [
    "**1. ¿Qué es Docker?**",
    "",
    "Docker es una plataforma que empaqueta aplicaciones en contenedores.",
    "",
    "```",
    "docker run hello-world",
    "```",
  ].join("\n"),
});
```

Markdown `**bold**` and fenced code are inserted; `#` lines would become `HEADING_*`.

## 2. Find paragraphs

```js
await tools["google-docs"].findElement({ documentId: DOC_ID, elementType: "paragraph" });
```

## 3. Normalize text style over the inserted range

```js
await tools["google-docs"].applyTextStyle({
  documentId: DOC_ID,
  target: { startIndex: START, endIndex: END },
  style: { fontFamily: "Calibri", fontSize: 12, foregroundColor: "#000000", bold: false },
});
```

## 4. Normalize each paragraph (wide ranges only affect the first)

```js
for (const idx of paragraphIndices) {
  await tools["google-docs"].applyParagraphStyle({
    documentId: DOC_ID,
    target: { indexWithinParagraph: idx },
    style: { namedStyleType: "NORMAL_TEXT", alignment: "JUSTIFIED", spaceAbove: 6, spaceBelow: 6 },
  });
}
```

## 5. Re-apply bold to headings only

```js
await tools["google-docs"].applyTextStyle({
  documentId: DOC_ID,
  target: { textToFind: "1. ¿Qué es Docker?" },
  style: { bold: true },
});
```

## 6. Verify

Re-read with `format: "json"` and confirm: no `HEADING_*` named styles, no bold body runs, Calibri 12 black, body JUSTIFIED.
