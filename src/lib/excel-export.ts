/**
 * lib/excel-export.ts — Shared helper for exporting a report as a real .xlsx
 * file (not just CSV), used by the IRD VAT register reports so their layout
 * (merged header cells, exact Nepali column headers, multi-row header block)
 * matches the government upload template column-for-column.
 *
 * Uses the "xlsx" (SheetJS community) package — sufficient for our needs
 * since these files are for data upload, not visual presentation: cell
 * merges and column widths work, rich cell styling (bold/borders) does not
 * in the community build, so we don't attempt it here.
 */

import * as XLSX from 'xlsx';

export interface MergeRange {
  s: { r: number; c: number };
  e: { r: number; c: number };
}

/**
 * Writes a 2D array-of-arrays (aoa) to a single-sheet .xlsx file and
 * triggers a browser download.
 *
 * @param filename   e.g. "Bikri-Khata-2082-Chaitra.xlsx"
 * @param sheetName  Excel tab name (max 31 chars, no special chars)
 * @param aoa        rows of cell values, in the exact order they should appear
 * @param merges     merged cell ranges (0-indexed row/col), e.g. grouped headers
 * @param colWidths  optional column widths (character units)
 */
export function exportAoaToXlsx(
  filename: string,
  sheetName: string,
  aoa: (string | number | null)[][],
  merges: MergeRange[] = [],
  colWidths?: number[],
): void {
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  if (merges.length) ws['!merges'] = merges;
  if (colWidths?.length) ws['!cols'] = colWidths.map(w => ({ wch: w }));

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  XLSX.writeFile(wb, filename);
}
