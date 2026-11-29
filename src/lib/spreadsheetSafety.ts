/** Neutralize spreadsheet formulas, including whitespace-prefixed payloads. */
export function spreadsheetText(value: unknown): string {
  const text = String(value ?? "");
  return /^[\s\u0000-\u001f]*[=+@-]/u.test(text) || /^[\t\r\n]/u.test(text)
    ? `'${text}` : text;
}

export function csvCell(value: unknown): string {
  return `"${spreadsheetText(value).replace(/"/g, '""')}"`;
}