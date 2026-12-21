import React, { useRef, useEffect } from 'react';
import { CAIRO_FONT_CSS, PRINT_FONT_STACK } from '../utils/printFonts';

export type PrintPaper = 'A4' | 'A5';

interface PrintPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  /** Complete standalone document. Preferred: it carries its own styles and fonts. */
  htmlContent?: string;
  language?: 'ar' | 'en';
  /** Paper size used when htmlContent does not declare its own @page rule. */
  paper?: PrintPaper;
  children?: React.ReactNode;
}

/**
 * Reads the stylesheets already loaded by the app so a JSX print body can be
 * printed without reaching for the Tailwind CDN. Cross-origin sheets (web fonts)
 * cannot be read and are skipped; printed documents embed their own fonts.
 */
const collectDocumentCss = (): string => {
  const chunks: string[] = [];
  const sheets = Array.from(document.styleSheets || []);
  for (const sheet of sheets) {
    let rules: CSSRuleList | null = null;
    try {
      rules = sheet.cssRules;
    } catch {
      rules = null; // cross-origin stylesheet
    }
    if (!rules) continue;
    for (const rule of Array.from(rules)) {
      const text = rule.cssText || '';
      if (!text || text.startsWith('@import')) continue;
      chunks.push(text);
    }
  }
  return chunks.join('\n');
};

const pageRule = (paper: PrintPaper) =>
  `@page { size: ${paper} portrait; margin: ${paper === 'A4' ? '10mm' : '7mm'}; }`;

export const PrintPreviewModal: React.FC<PrintPreviewModalProps> = ({
  isOpen,
  onClose,
  title,
  htmlContent,
  language = 'ar',
  paper = 'A5' as PrintPaper,
  children,
}) => {
  const printIframeRef = useRef<HTMLIFrameElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const hasPrintedRef = useRef(false);

  const getFullHtml = () => {
    if (htmlContent) {
      // Only inject a page size when the document does not declare one itself.
      // (The old guard also matched "background-size:", so the rule was never injected.)
      if (htmlContent.includes('@page')) return htmlContent;
      const style = `<style>${pageRule(paper)}</style>`;
      return htmlContent.includes('</head>')
        ? htmlContent.replace('</head>', `${style}</head>`)
        : `${style}${htmlContent}`;
    }

    const inner = contentRef.current?.innerHTML || '';
    const appCss = collectDocumentCss();
    const dir = language === 'en' ? 'ltr' : 'rtl';
    return `<!DOCTYPE html>
      <html lang="${language}" dir="${dir}">
      <head>
        <meta charset="UTF-8">
        <title>${title}</title>
        <style>${CAIRO_FONT_CSS}</style>
        <style>${appCss}</style>
        <style>
          ${pageRule(paper)}
          html { font-size: 16px !important; }
          html, body { margin: 0; padding: 0; background: #ffffff; }
          body {
            font-family: ${PRINT_FONT_STACK};
            direction: ${dir};
            color: #0f172a;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          tr, td, th { break-inside: avoid; page-break-inside: avoid; }
          thead { display: table-header-group; }
        </style>
      </head>
      <body dir="${dir}">
        <div class="p-4">${inner}</div>
      </body>
      </html>`;
  };

  // Open the browser's native print dialog directly (no preview overlay).
  useEffect(() => {
    if (!isOpen) {
      hasPrintedRef.current = false;
      return;
    }
    if (hasPrintedRef.current) return;
    hasPrintedRef.current = true;

    // One frame so offscreen children (if any) are rendered before capture.
    const prepareTimer = setTimeout(() => {
      const printFrame = printIframeRef.current;
      const fullHtml = getFullHtml();
      const finish = () => onClose();

      try {
        if (!printFrame || !printFrame.contentWindow) {
          finish();
          return;
        }
        const win = printFrame.contentWindow;
        const idoc = printFrame.contentDocument || win.document;
        idoc.open();
        idoc.write(fullHtml);
        idoc.close();

        // Everything the document needs is inlined, so there is nothing to wait
        // for except the embedded font being ready. No fixed delay, no network.
        const fontsReady: Promise<unknown> =
          (idoc as Document & { fonts?: FontFaceSet }).fonts &&
          (idoc as Document & { fonts: FontFaceSet }).fonts.ready
            ? (idoc as Document & { fonts: FontFaceSet }).fonts.ready
            : Promise.resolve();

        let printed = false;
        const runPrint = () => {
          if (printed) return;
          printed = true;
          win.onafterprint = finish;
          try {
            win.focus();
            win.print();
          } catch (err) {
            // Never fall back to window.print() here: that would print the whole
            // app (sidebar, buttons) instead of the document.
            console.warn('[PrintPreviewModal] print frame could not be printed', err);
          }
          // Fallback close in case onafterprint never fires (some browsers).
          setTimeout(finish, 1200);
        };

        Promise.race([fontsReady, new Promise((resolve) => setTimeout(resolve, 1500))]).then(() => {
          if (typeof win.requestAnimationFrame === 'function') {
            win.requestAnimationFrame(() => setTimeout(runPrint, 0));
          } else {
            setTimeout(runPrint, 0);
          }
        });
      } catch (err) {
        console.warn('[PrintPreviewModal] could not build the print document', err);
        finish();
      }
    }, 0);

    return () => clearTimeout(prepareTimer);
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <>
      {/* Offscreen render of children so their markup can be captured for printing */}
      {!htmlContent && children && (
        <div
          ref={contentRef}
          aria-hidden="true"
          style={{ position: 'fixed', left: '-9999px', top: 0, width: '800px' }}
        >
          {children}
        </div>
      )}

      {/* Hidden iframe used to trigger the native print dialog on the same page */}
      <iframe
        ref={printIframeRef}
        style={{ position: 'absolute', width: '0px', height: '0px', border: 'none', left: '-9999px', top: '-9999px' }}
        title="print-frame-isolated"
      />
    </>
  );
};
