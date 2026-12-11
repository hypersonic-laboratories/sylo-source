import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { decodeEntities } from "./entities";
import { docxToMarkdown, readOffice, sharedStrings, sheetToTable, slideToMarkdown } from "./office";

/** A zip holding one file, as the three kinds of Office file are. */
const wrap = (name: string, text: string) => zipSync({ [name]: strToU8(text) });

describe("office files", () => {
  it("reads a docx: headings, lists, text and a table", () => {
    const xml =
      `<w:document><w:body>` +
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Plan</w:t></w:r></w:p>` +
      `<w:p><w:r><w:t xml:space="preserve">First </w:t></w:r><w:r><w:t>para &amp; more</w:t></w:r></w:p>` +
      `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>item</w:t></w:r></w:p>` +
      `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr>` +
      `<w:tr><w:tc><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
      `</w:body></w:document>`;
    const md = docxToMarkdown(xml);
    expect(md).toBe("# Plan\n\nFirst para & more\n\n- item\n\n| A | B |\n| --- | --- |\n| 1 | 2 |");
    const doc = readOffice(wrap("word/document.xml", xml), "plan.docx");
    expect(doc).toEqual({ type: "markdown", text: md });
  });

  it("reads an xlsx: shared strings, numbers, gaps and sheet names", () => {
    const strings = sharedStrings(`<sst><si><t>Name</t></si><si><r><t>Re</t></r><r><t>ad</t></r></si></sst>`);
    expect(strings).toEqual(["Name", "Read"]);
    const t = sheetToTable(
      `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2"><v>42</v></c><c r="B2" t="b"><v>1</v></c></row></sheetData></worksheet>`,
      strings,
    );
    expect(t.rows).toEqual([
      ["Name", "", "Read"],
      ["42", "TRUE"],
    ]);
    const zip = zipSync({
      "xl/workbook.xml": strToU8(`<workbook><sheets><sheet name="Totals" sheetId="1" r:id="rId1"/></sheets></workbook>`),
      "xl/_rels/workbook.xml.rels": strToU8(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`),
      "xl/sharedStrings.xml": strToU8(`<sst><si><t>Hi</t></si></sst>`),
      "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>`),
    });
    const doc = readOffice(zip, "b.xlsx");
    expect(doc.type).toBe("sheets");
    if (doc.type === "sheets") {
      expect(doc.sheets[0].name).toBe("Totals");
      expect(doc.sheets[0].table.rows).toEqual([["Hi"]]);
    }
  });

  it("reads a pptx: slides in numeric order, the first line as the title", () => {
    expect(slideToMarkdown(`<p:sld><a:p><a:r><a:t>Title</a:t></a:r></a:p><a:p><a:r><a:t>Point</a:t></a:r></a:p></p:sld>`, 2)).toBe("## 2. Title\n\n- Point");
    const zip = zipSync({
      "ppt/slides/slide10.xml": strToU8(`<a:p><a:t>Ten</a:t></a:p>`),
      "ppt/slides/slide2.xml": strToU8(`<a:p><a:t>Two</a:t></a:p>`),
    });
    const doc = readOffice(zip, "d.pptx");
    expect(doc).toEqual({ type: "markdown", text: "## 1. Two\n\n## 2. Ten" });
  });

  it("refuses what is not the kind of zip its name says", () => {
    expect(() => readOffice(wrap("hello.txt", "x"), "a.docx")).toThrow();
    expect(() => readOffice(new Uint8Array([1, 2, 3]), "a.xlsx")).toThrow();
  });
});

describe("entities", () => {
  it("decodes the named ones a document uses, and numeric ones, and leaves what it does not know", () => {
    expect(decodeEntities("A &amp; B &lt;c&gt; &#65;&#x42; &nosuch;")).toBe("A & B <c> AB &nosuch;");
  });
});
