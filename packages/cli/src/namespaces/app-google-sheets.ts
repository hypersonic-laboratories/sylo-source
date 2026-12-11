// Google Sheets' tools under `sylo app`, at the toolkit version its connector entry pins. A row is added as raw values, never read as a
// formula, so nothing the model writes can make the sheet fetch or compute anything; the person can remove the row there.
import { driveFiles } from "./app-google-drive.ts";
import type { AppTools, ArgValues, Json } from "./app-tool.ts";
import { count, items, member, oneLine, text } from "./app-tool.ts";

const MAX_ROWS = 200;

function cell(value: Json): string {
  if (typeof value === "string") {
    return value;
  }
  return typeof value === "number" || typeof value === "boolean" ? String(value) : "";
}

/** The range's rows, one line each, cells joined by ` | `: every row stripped as one item. */
function rowsWords(data: Json, values: ArgValues): string {
  const rows = items(member(data, "values"));
  if (rows.length === 0) {
    return `${String(values.range)} is empty.`;
  }
  const numbered = rows.slice(0, MAX_ROWS).map((row, index) => {
    const cells = [...items(row).map((each) => oneLine(cell(each), 200))];
    return `${index + 1}. ${cells.join(" | ")}`.trimEnd();
  });
  const more = rows.length > MAX_ROWS ? [`(${rows.length - MAX_ROWS} more rows: read a smaller range.)`] : [];
  return [...numbered, ...more].join("\n");
}

function appendedWords(data: Json, _values: ArgValues): string {
  const where = text(member(member(data, "updates"), "updatedRange")) ?? "";
  const cells = count(member(member(data, "updates"), "updatedCells"));
  const written = cells === undefined ? "" : `, ${cells} cells`;
  return `Added a row to the spreadsheet${where === "" ? "" : ` at ${oneLine(where, 100)}`}${written}. The person can change or remove it there.`;
}

/** A row's cells as the model writes them, `|` between cells; each cell kept as text. */
function cellsOf(row: string): string[] {
  return row.split("|").map((each) => each.trim());
}

export const GOOGLE_SHEETS_TOOLS: AppTools = {
  app: "google-sheets",
  name: "Google Sheets",
  version: "20261018_00",
  tools: [
    {
      name: "google-sheets.search",
      class: "read",
      summary: "Find spreadsheets in the person's Google Sheets by name.",
      description: "Names are matched from their start.",
      args: [
        { name: "query", type: "string", description: "The start of the spreadsheet's name, such as Budget.", required: true, maxLength: 200 },
        { name: "limit", type: "integer", description: "Most spreadsheets to list.", min: 1, max: 30, default: 10 },
      ],
      output: { maxChars: 5000 },
      examples: [{ command: "sylo app run --tool google-sheets.search --arg query=Budget", description: "The budget spreadsheets." }],
      mapper: "google-sheets.search@1",
      arguments: (values) => ({ query: values.query, max_results: values.limit }),
      map: (data, _values) => driveFiles(items(member(data, "spreadsheets")), "No spreadsheets match."),
    },
    {
      name: "google-sheets.read",
      class: "read",
      summary: "Read a range of a Google Sheet, row by row, cells as the sheet shows them.",
      args: [
        { name: "sheet", type: "string", description: "The spreadsheet's id, from google-sheets.search.", required: true, maxLength: 100 },
        { name: "range", type: "string", description: "In A1 notation, such as Sheet1!A1:F50.", required: true, maxLength: 100 },
      ],
      output: { maxChars: 8000 },
      examples: [
        {
          command: "sylo app run --tool google-sheets.read --arg sheet=1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --arg range=Sheet1!A1:F50",
          description: "The first rows.",
        },
      ],
      mapper: "google-sheets.read@1",
      arguments: (values) => ({ spreadsheet_id: values.sheet, range: values.range, value_render_option: "FORMATTED_VALUE" }),
      map: rowsWords,
      failed: {
        code: "not_found",
        message: "Google Sheets has no such spreadsheet or range the person can see.",
        hint: "Check the id and the sheet's name in the range.",
      },
    },
    {
      name: "google-sheets.add-row",
      class: "draft",
      reaches: "self",
      summary: "Add one row at the end of a table in a Google Sheet.",
      description: "Cells are separated by |, and written as text, never as formulas. The person can remove the row there.",
      args: [
        { name: "sheet", type: "string", description: "The spreadsheet's id, from google-sheets.search.", required: true, maxLength: 100 },
        { name: "range", type: "string", description: "The table, in A1 notation, such as Sheet1!A:D.", required: true, maxLength: 100 },
        { name: "row", type: "string", description: "The cells, such as 2026-10-22 | Groceries | 42.50.", required: true, maxLength: 5000 },
      ],
      output: { maxChars: 500 },
      examples: [
        {
          command:
            'sylo app draft --tool google-sheets.add-row --arg sheet=1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --arg range=Sheet1!A:C --arg "row=2026-10-22 | Groceries | 42.50"',
          description: "Add a spending row.",
        },
      ],
      mapper: "google-sheets.add-row@1",
      // The cells are what is written; the sheet and the range say where.
      written: (values) => cellsOf(String(values.row)).filter((each) => each !== ""),
      destination: { arg: "sheet", label: "The spreadsheet" },
      arguments: (values) => ({
        spreadsheetId: values.sheet,
        range: values.range,
        values: [cellsOf(String(values.row))],
        valueInputOption: "RAW",
        insertDataOption: "INSERT_ROWS",
        majorDimension: "ROWS",
      }),
      map: appendedWords,
      failed: { code: "not_found", message: "Google Sheets couldn't add the row there.", hint: "Check the id and the sheet's name in the range." },
    },
  ],
};
