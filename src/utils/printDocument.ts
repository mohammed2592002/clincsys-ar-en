import { CAIRO_FONT_CSS, PRINT_FONT_STACK } from './printFonts';

/**
 * Printed documents are built as a complete standalone HTML string and handed to
 * the print frame. Everything they need (styles, fonts) is inlined, so a print
 * never depends on the network and can never come out blank or unstyled, even
 * on a machine that has lost its connection in the middle of a shift.
 */

export type PrintPaper = 'A4' | 'A5';

export interface PrintDocumentOptions {
  title: string;
  language?: 'ar' | 'en';
  paper: PrintPaper;
  /** Page margin override, e.g. '8mm'. Defaults per paper size. */
  margin?: string;
  /** Document specific CSS, appended after the shared sheet. */
  css?: string;
  /** Inner HTML for the document body. */
  body: string;
}

const escapeHtml = (value: unknown): string =>
  String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export { escapeHtml };

const BASE_CSS = (paper: PrintPaper, margin: string, fontSize: string) => `
  @page { size: ${paper} portrait; margin: ${margin}; }

  html, body { margin: 0; padding: 0; background: #ffffff; }
  body {
    font-family: ${PRINT_FONT_STACK};
    color: #0f172a;
    font-size: ${fontSize};
    line-height: 1.45;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
    font-variant-numeric: tabular-nums;
  }
  * { box-sizing: border-box; }
  h1, h2, h3, p, ul, ol { margin: 0; }
  img { max-width: 100%; }
  table { width: 100%; border-collapse: collapse; }

  /* Never tear a row in half across two sheets of paper. */
  thead { display: table-header-group; }
  tfoot { display: table-row-group; }
  tr, td, th { break-inside: avoid; page-break-inside: avoid; }
  .keep { break-inside: avoid; page-break-inside: avoid; }

  .doc { width: 100%; }
  .hdr {
    display: flex; justify-content: space-between; align-items: flex-start;
    gap: 8mm; border-bottom: 1.4pt solid #0f172a; padding-bottom: 3mm;
  }
  .hdr-main { min-width: 0; }
  .clinic-name { font-size: 15pt; font-weight: 900; line-height: 1.15; }
  .clinic-sub { font-size: 8.6pt; color: #475569; margin-top: 1mm; }
  .clinic-contact { font-size: 8pt; color: #64748b; margin-top: 1mm; }
  .logo { width: 26mm; height: 20mm; object-fit: contain; }
  .logo-ph {
    width: 14mm; height: 14mm; border: 0.8pt solid #cbd5e1; border-radius: 2mm;
    display: flex; align-items: center; justify-content: center;
    font-size: 7pt; font-weight: 800; color: #94a3b8; letter-spacing: 0.02em;
  }
  .doc-title {
    text-align: center; font-size: 12pt; font-weight: 900;
    border-top: 0.8pt solid #cbd5e1; border-bottom: 0.8pt solid #cbd5e1;
    padding: 1.6mm 0; margin: 4mm 0 3mm;
  }
  .doc-sub { text-align: center; font-size: 8pt; color: #64748b; margin-bottom: 3mm; }
  .kv {
    display: grid; grid-template-columns: 1fr 1fr; gap: 1.6mm 6mm;
    font-size: 9pt; background: #f8fafc; border: 0.6pt solid #e2e8f0;
    border-radius: 2mm; padding: 2.6mm 3mm; margin-bottom: 4mm;
  }
  .kv .k { color: #475569; font-weight: 700; }
  .kv .v { font-weight: 700; color: #0f172a; }
  table.t { width: 100%; border-collapse: collapse; font-size: 8.8pt; }
  table.t th {
    background: #f1f5f9; border: 0.6pt solid #cbd5e1; padding: 1.5mm 1.8mm;
    text-align: start; font-weight: 800; color: #334155;
  }
  table.t td { border: 0.6pt solid #cbd5e1; padding: 1.5mm 1.8mm; vertical-align: top; }
  .num { text-align: end; white-space: nowrap; }
  .center { text-align: center; }
  .totals { width: 64mm; margin-inline-start: auto; margin-top: 3mm; font-size: 9pt; }
  .totals .row { display: flex; justify-content: space-between; gap: 4mm; padding: 1.2mm 2mm; }
  .totals .row.paid { color: #047857; background: #ecfdf5; border-radius: 1.5mm; font-weight: 800; }
  .totals .row.due { color: #b45309; background: #fffbeb; border-radius: 1.5mm; font-weight: 800; }
  .box {
    border: 0.6pt solid #cbd5e1; border-radius: 2mm; padding: 2.4mm 3mm;
    margin-top: 3mm; font-size: 8.6pt;
  }
  .box-title { font-weight: 800; color: #334155; margin-bottom: 1.4mm; }
  .receipt-line { border-top: 0.6pt solid #e2e8f0; padding-top: 1.2mm; margin-top: 1.2mm; }
  .receipt-line:first-of-type { border-top: none; padding-top: 0; margin-top: 0; }
  .muted { color: #64748b; }
  .sign {
    display: flex; justify-content: space-between; align-items: flex-start; gap: 10mm;
    margin-top: 7mm; padding-top: 3mm; border-top: 0.8pt solid #cbd5e1;
    font-size: 8pt; color: #475569;
  }
  .sign > div { flex: 1 1 0; min-width: 0; }
  .sign .sign-label { display: block; }
  .sign .sign-line { display: block; border-bottom: 0.7pt dotted #94a3b8; margin-top: 6mm; }
  .sign .stamp { text-align: center; }
  .sign .meta { text-align: end; font-size: 7.4pt; color: #64748b; }
  .foot-note { margin-top: 2.5mm; font-size: 7.6pt; color: #64748b; text-align: center; }

  /* A5 sheets are half the height: tighten the rhythm so a whole document, the
     signature block included, stays on one sheet instead of spilling onto a second. */
  ${paper === 'A5' ? `
  .hdr { padding-bottom: 2.4mm; }
  .doc-title { margin: 2.5mm 0 2mm; padding: 1.2mm 0; font-size: 11.5pt; }
  .doc-sub { margin-bottom: 2mm; }
  .kv { padding: 2mm 2.6mm; margin-bottom: 3mm; gap: 1.2mm 5mm; }
  table.t td, table.t th { padding: 1.2mm 1.6mm; }
  .box { margin-top: 2.4mm; padding: 2mm 2.6mm; }
  .sign { margin-top: 4mm; padding-top: 2.2mm; }
  .totals { margin-top: 2.4mm; }
  ` : ''}
`;

export function buildPrintDocument({
  title,
  language = 'ar',
  paper,
  margin,
  css = '',
  body,
}: PrintDocumentOptions): string {
  const dir = language === 'en' ? 'ltr' : 'rtl';
  const defaultMargin = paper === 'A4' ? '10mm' : '7mm';
  const fontSize = paper === 'A4' ? '9.6pt' : '9pt';

  return `<!DOCTYPE html>
<html lang="${language}" dir="${dir}">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(title)}</title>
<style>${CAIRO_FONT_CSS}</style>
<style>${BASE_CSS(paper, margin || defaultMargin, fontSize)}</style>
<style>${css}</style>
</head>
<body dir="${dir}">
${body}
</body>
</html>`;
}

/** Money with thousands separators, never printed as "-0". */
export function printMoney(value: unknown, isEn: boolean, options?: { negative?: boolean }): string {
  const raw = Number(value);
  const amount = Number.isFinite(raw) ? raw : 0;
  const abs = Math.abs(amount);
  const text = abs.toLocaleString('en-US');
  const currency = isEn ? 'EGP' : 'ج.م';
  const sign = amount < 0 ? '-' : options?.negative && abs > 0 ? '-' : '';
  return `${sign}${text} ${currency}`;
}

/** Plain count/number with separators (no currency). */
export function printNumber(value: unknown): string {
  const raw = Number(value);
  return (Number.isFinite(raw) ? raw : 0).toLocaleString('en-US');
}
