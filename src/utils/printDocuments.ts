import { buildPrintDocument, escapeHtml, printMoney, printNumber } from './printDocument';

/**
 * Print builders for the financial documents (invoice, payment receipt and the
 * shift closing report). They return a complete standalone HTML document, so the
 * print frame never needs Tailwind, a web font or any other network resource.
 */

export interface PrintClinic {
  name?: string;
  nameAr?: string;
  nameEn?: string;
  doctorName?: string;
  doctorNameEn?: string;
  doctorSpecialtyAr?: string;
  doctorSpecialtyEn?: string;
  doctorPhone?: string;
  additionalPhones?: string[];
  address?: string;
  logoUrl?: string;
}

export interface PrintReceiptRow {
  id: string;
  receiptNumber?: string;
  kind?: string;
  amount: number;
  at?: string;
  actor?: string;
  role?: string;
}

export interface InvoiceProcedureRow {
  name: string;
  toothLabel?: string;
  price: number;
}

export interface InvoicePrintData {
  isEn: boolean;
  clinic: PrintClinic;
  printedAt: string;
  patientName: string;
  patientPhone?: string;
  date?: string;
  time?: string;
  completed: boolean;
  procedures: InvoiceProcedureRow[];
  price: number;
  paid: number;
  remaining: number;
  receipts: PrintReceiptRow[];
  notes?: string;
}

export interface ReceiptPrintData {
  isEn: boolean;
  clinic: PrintClinic;
  printedAt: string;
  receiptNumber?: string;
  patientName: string;
  patientPhone?: string;
  sessionDate?: string;
  sessionTime?: string;
  treatment?: string;
  price: number;
  paid: number;
  remaining: number;
  receipts: PrintReceiptRow[];
  notes?: string;
}

export interface ShiftMethodRow {
  method: string;
  label: string;
  revenue: number;
  expense: number;
  net: number;
  isCash?: boolean;
}

export interface ShiftExpenseRow {
  id?: string;
  title: string;
  category?: string;
  method: string;
  amount: number;
}

export interface ShiftBookingRow {
  id?: string;
  time: string;
  patientName: string;
  treatment: string;
  method: string;
  price: number;
  paid: number;
  remaining: number;
  unpaid: boolean;
}

export interface ShiftReportData {
  isEn: boolean;
  clinic: PrintClinic;
  businessDate?: string;
  closedAt?: string;
  isClosed: boolean;
  cashier?: string;
  startCash: number;
  totalRevenue: number;
  expensesTotal: number;
  remainingRevenue: number;
  netRevenue: number;
  methods: ShiftMethodRow[];
  expectedCash: number;
  actualCash: number;
  discrepancy: number;
  expenses: ShiftExpenseRow[];
  bookings: ShiftBookingRow[];
  notes?: string;
  printedAt: string;
}

const L = (isEn: boolean, ar: string, en: string) => (isEn ? en : ar);

const clinicName = (clinic: PrintClinic, isEn: boolean) =>
  (isEn ? clinic.nameEn || clinic.nameAr || clinic.name : clinic.nameAr || clinic.name) || '';

const clinicSubtitle = (clinic: PrintClinic, isEn: boolean) =>
  (isEn ? clinic.doctorSpecialtyEn : clinic.doctorSpecialtyAr) || '';

/** Clinics often save the title with the name ("د. أحمد"); the header adds it itself. */
const stripDoctorTitle = (name: string): string =>
  name.replace(/^\s*(?:أ\.?\s*)?(?:د\.\s*|د\s+|Dr\.?\s+|Doctor\s+)/i, '').trim();

const clinicDoctor = (clinic: PrintClinic, isEn: boolean) =>
  stripDoctorTitle((isEn ? clinic.doctorNameEn || clinic.doctorName : clinic.doctorName) || '');

// No logo means no logo: an empty placeholder box on a clinic's own paperwork
// reads as a printing fault, so the header simply closes up without one.
const logoBlock = (clinic: PrintClinic) =>
  clinic.logoUrl && clinic.logoUrl.trim() !== ''
    ? `<img src="${escapeHtml(clinic.logoUrl)}" alt="" class="logo">`
    : '';

const contactLines = (clinic: PrintClinic, isEn: boolean) => {
  const phones = [clinic.doctorPhone, ...(clinic.additionalPhones || [])].filter(Boolean) as string[];
  const rows: string[] = [];
  if (clinicDoctor(clinic, isEn)) {
    rows.push(`<div class="clinic-sub">${escapeHtml(L(isEn, 'د.', 'Dr.'))} ${escapeHtml(clinicDoctor(clinic, isEn))}</div>`);
  }
  if (phones.length) {
    rows.push(`<div class="clinic-contact">${escapeHtml(L(isEn, 'هاتف:', 'Phone:'))} ${escapeHtml(phones.join(' - '))}</div>`);
  }
  if (clinic.address) {
    rows.push(`<div class="clinic-contact">${escapeHtml(L(isEn, 'العنوان:', 'Address:'))} ${escapeHtml(clinic.address)}</div>`);
  }
  return rows.join('');
};

const receiptLines = (rows: PrintReceiptRow[], isEn: boolean) => {
  if (!rows.length) {
    return `<div class="muted">${escapeHtml(L(isEn, 'لا توجد إيصالات مسجلة لهذه الجلسة.', 'No receipts recorded for this session.'))}</div>`;
  }
  return rows
    .map((r) => {
      const kind = r.kind === 'refund'
        ? L(isEn, 'استرداد', 'Refund')
        : L(isEn, 'تحصيل', 'Payment');
      const amount = printMoney(r.kind === 'refund' ? -Math.abs(Number(r.amount) || 0) : r.amount, isEn);
      const meta = [r.at, r.actor, r.role].filter(Boolean).map((v) => escapeHtml(v)).join(' • ');
      return `<div class="receipt-line">
        <div class="receipt-no">${escapeHtml(r.receiptNumber || r.id)}</div>
        <div>${escapeHtml(kind)} • ${escapeHtml(amount)}</div>
        ${meta ? `<div class="muted">${meta}</div>` : ''}
      </div>`;
    })
    .join('');
};

const DOC_CSS = `
  .receipt-no { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 7.8pt; word-break: break-all; }
  .totals .row { font-size: 9pt; }
`;

export function buildInvoiceDocument(data: InvoicePrintData): string {
  const { isEn, clinic } = data;

  const procedureRows = data.procedures.length
    ? data.procedures
        .map(
          (p) => `<tr>
            <td>${escapeHtml(p.name)}${p.toothLabel ? ` <span class="muted">${escapeHtml(p.toothLabel)}</span>` : ''}</td>
            <td class="center">${escapeHtml(data.completed ? L(isEn, 'تم تقديم الخدمة', 'Completed') : L(isEn, 'موعد مجدول', 'Scheduled'))}</td>
            <td class="num">${escapeHtml(printMoney(p.price, isEn))}</td>
          </tr>`,
        )
        .join('')
    : `<tr><td colspan="3" class="center muted">${escapeHtml(L(isEn, 'لا توجد إجراءات مسجلة', 'No procedures recorded'))}</td></tr>`;

  const body = `
  <div class="doc">
    <div class="hdr">
      <div class="hdr-main">
        <div class="clinic-name">${escapeHtml(clinicName(clinic, isEn))}</div>
        ${clinicSubtitle(clinic, isEn) ? `<div class="clinic-sub">${escapeHtml(clinicSubtitle(clinic, isEn))}</div>` : ''}
        ${contactLines(clinic, isEn)}
      </div>
      ${logoBlock(clinic)}
    </div>

    <div class="doc-title">${escapeHtml(L(isEn, 'فاتورة علاج ومتابعة مالية', 'Treatment & Financial Invoice'))}</div>
    <div class="doc-sub">${escapeHtml(L(isEn, 'تاريخ طباعة الفاتورة:', 'Invoice printed:'))} ${escapeHtml(data.printedAt)}</div>

    <div class="kv">
      <div><span class="k">${escapeHtml(L(isEn, 'اسم المريض:', 'Patient name:'))}</span> <span class="v">${escapeHtml(data.patientName)}</span></div>
      <div><span class="k">${escapeHtml(L(isEn, 'رقم الهاتف:', 'Phone number:'))}</span> <span class="v">${escapeHtml(data.patientPhone || L(isEn, 'غير مسجل', 'Not recorded'))}</span></div>
      <div><span class="k">${escapeHtml(L(isEn, 'تاريخ الموعد:', 'Appointment date:'))}</span> <span class="v">${escapeHtml(data.date || '')}</span></div>
      <div><span class="k">${escapeHtml(L(isEn, 'توقيت الجلسة:', 'Appointment time:'))}</span> <span class="v">${escapeHtml(data.time || '')}</span></div>
    </div>

    <table class="t">
      <thead>
        <tr>
          <th>${escapeHtml(L(isEn, 'نوع الإجراء / العلاج الطبي', 'Procedure / Treatment'))}</th>
          <th class="center" style="width:26mm">${escapeHtml(L(isEn, 'الحالة', 'Status'))}</th>
          <th class="num" style="width:30mm">${escapeHtml(L(isEn, 'التكلفة (ج.م)', 'Total cost (EGP)'))}</th>
        </tr>
      </thead>
      <tbody>${procedureRows}</tbody>
    </table>

    <div class="totals keep">
      <div class="row"><span>${escapeHtml(L(isEn, 'إجمالي تكلفة العلاج:', 'Total treatment cost:'))}</span><span>${escapeHtml(printMoney(data.price, isEn))}</span></div>
      <div class="row paid"><span>${escapeHtml(L(isEn, 'إجمالي المسدد حتى الآن:', 'Paid to date:'))}</span><span>${escapeHtml(printMoney(data.paid, isEn))}</span></div>
      <div class="row due"><span>${escapeHtml(L(isEn, 'المتبقي في الجلسات القادمة:', 'Remaining balance:'))}</span><span>${escapeHtml(printMoney(data.remaining, isEn))}</span></div>
    </div>

    <div class="box keep">
      <div class="box-title">${escapeHtml(L(isEn, 'الإيصالات المؤكدة (وقت التحصيل بتوقيت القاهرة)', 'Confirmed receipts (Cairo collection time)'))}</div>
      ${receiptLines(data.receipts, isEn)}
    </div>

    ${data.notes ? `<div class="box keep">
      <div class="box-title">${escapeHtml(L(isEn, 'ملاحظات وسجل الدفعات:', 'Notes and payment history:'))}</div>
      <div class="pre">${escapeHtml(data.notes)}</div>
    </div>` : ''}

    <div class="sign keep">
      <div><span class="sign-label">${escapeHtml(L(isEn, 'توقيع الحسابات / السكرتارية', 'Accounts / reception signature'))}</span><span class="sign-line"></span></div>
      <div class="stamp"><span class="sign-label">${escapeHtml(L(isEn, 'توقيع طبيب العيادة', 'Clinic doctor signature'))}</span><span class="sign-line"></span></div>
    </div>
  </div>`;

  return buildPrintDocument({
    title: L(isEn, 'فاتورة علاج ومتابعة مالية', 'Treatment & Financial Invoice'),
    language: isEn ? 'en' : 'ar',
    paper: 'A5',
    css: `${DOC_CSS} .pre { white-space: pre-line; }`,
    body,
  });
}

export function buildReceiptDocument(data: ReceiptPrintData): string {
  const { isEn, clinic } = data;

  const body = `
  <div class="doc">
    <div class="hdr">
      <div class="hdr-main">
        <div class="clinic-name">${escapeHtml(clinicName(clinic, isEn))}</div>
        ${clinicSubtitle(clinic, isEn) ? `<div class="clinic-sub">${escapeHtml(clinicSubtitle(clinic, isEn))}</div>` : ''}
        ${contactLines(clinic, isEn)}
      </div>
      ${logoBlock(clinic)}
    </div>

    <div class="doc-title">${escapeHtml(L(isEn, 'إيصال تحصيل ومستحقات مالية', 'Payment Receipt & Due Balance'))}</div>
    <div class="doc-sub">
      ${data.receiptNumber ? `${escapeHtml(L(isEn, 'رقم الإيصال:', 'Receipt no:'))} <span class="mono">${escapeHtml(data.receiptNumber)}</span> • ` : ''}
      ${escapeHtml(L(isEn, 'تاريخ الطباعة:', 'Print date:'))} ${escapeHtml(data.printedAt)}
    </div>

    <div class="kv">
      <div><span class="k">${escapeHtml(L(isEn, 'اسم المريض:', 'Patient name:'))}</span> <span class="v">${escapeHtml(data.patientName)}</span></div>
      <div><span class="k">${escapeHtml(L(isEn, 'الهاتف:', 'Phone:'))}</span> <span class="v">${escapeHtml(data.patientPhone || L(isEn, 'غير مسجل', 'Not recorded'))}</span></div>
    </div>

    <table class="t">
      <tbody>
        <tr>
          <th style="width:44mm">${escapeHtml(L(isEn, 'تاريخ الموعد / الجلسة', 'Session date & time'))}</th>
          <td>${escapeHtml([data.sessionDate, data.sessionTime].filter(Boolean).join(' • '))}</td>
        </tr>
        <tr>
          <th>${escapeHtml(L(isEn, 'الإجراء الطبي أو الخدمة', 'Medical procedure / service'))}</th>
          <td>${escapeHtml(data.treatment || L(isEn, 'علاج أسنان', 'Dental treatment'))}</td>
        </tr>
        <tr>
          <th>${escapeHtml(L(isEn, 'إجمالي التكلفة', 'Total cost'))}</th>
          <td class="num">${escapeHtml(printMoney(data.price, isEn))}</td>
        </tr>
        <tr>
          <th>${escapeHtml(L(isEn, 'المبلغ المدفوع / المحصل', 'Collected amount (paid)'))}</th>
          <td class="num">${escapeHtml(printMoney(data.paid, isEn))}</td>
        </tr>
        <tr>
          <th>${escapeHtml(L(isEn, 'المتبقي (الأقساط)', 'Remaining balance (due)'))}</th>
          <td class="num" style="color:#b91c1c;font-weight:800">${escapeHtml(printMoney(data.remaining, isEn))}</td>
        </tr>
      </tbody>
    </table>

    <div class="box keep">
      <div class="box-title">${escapeHtml(L(isEn, 'الإيصالات المؤكدة (وقت التحصيل بتوقيت القاهرة)', 'Confirmed receipts (Cairo collection time)'))}</div>
      ${receiptLines(data.receipts, isEn)}
    </div>

    ${data.notes ? `<div class="box keep">
      <div class="box-title">${escapeHtml(L(isEn, 'ملاحظات وحركات التحصيل:', 'Notes & transaction logs:'))}</div>
      <div class="pre">${escapeHtml(data.notes)}</div>
    </div>` : ''}

    <div class="sign keep">
      <div><span class="sign-label">${escapeHtml(L(isEn, 'توقيع الموظف المختص / الاستقبال', 'Reception / staff signature'))}</span><span class="sign-line"></span></div>
      <div class="stamp"><span class="sign-label">${escapeHtml(L(isEn, 'ختم العيادة', 'Clinic stamp'))}</span><span class="sign-line"></span></div>
    </div>
  </div>`;

  return buildPrintDocument({
    title: L(isEn, 'إيصال تحصيل ومستحقات مالية', 'Payment Receipt & Due Balance'),
    language: isEn ? 'en' : 'ar',
    paper: 'A5',
    css: `${DOC_CSS} .pre { white-space: pre-line; } .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 8pt; }`,
    body,
  });
}

const SHIFT_CSS = `
  .badge {
    display: inline-block; background: #0f172a; color: #ffffff; font-weight: 800;
    font-size: 9pt; padding: 1mm 2.6mm; border-radius: 1.4mm;
  }
  .hdr-meta { text-align: end; font-size: 8.4pt; color: #475569; line-height: 1.6; }
  .hdr-meta b { color: #0f172a; }
  .summary {
    display: grid; grid-template-columns: repeat(5, 1fr); gap: 2mm;
    background: #f8fafc; border: 0.6pt solid #cbd5e1; border-radius: 2mm;
    padding: 2.4mm; margin: 4mm 0;
  }
  .summary .cell { background: #ffffff; border: 0.6pt solid #e2e8f0; border-radius: 1.5mm; padding: 1.8mm 2mm; }
  .summary .cell.hi { background: #fffbeb; border-color: #fcd34d; }
  .summary .lbl { display: block; font-size: 7.4pt; color: #64748b; font-weight: 700; margin-bottom: 0.8mm; }
  .summary .val { font-size: 9.6pt; font-weight: 900; color: #0f172a; }
  .summary .val.green { color: #047857; }
  .summary .val.red { color: #be123c; }
  .summary .val.amber { color: #b45309; }
  .summary .val.indigo { color: #3730a3; }
  .section { margin-top: 4mm; }
  .section-title { font-size: 9pt; font-weight: 900; color: #0f172a; margin-bottom: 1.6mm; }
  .recon {
    border: 0.6pt solid #a5b4fc; background: #eef2ff; border-radius: 2mm;
    padding: 2.4mm 3mm; margin-top: 4mm; font-size: 8.6pt;
  }
  .recon-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 2mm 5mm; margin-top: 1.4mm; }
  .recon .lbl { display: block; font-size: 7.6pt; color: #475569; }
  .recon .val { font-weight: 800; }
  .recon-status {
    display: flex; justify-content: space-between; gap: 4mm; flex-wrap: wrap;
    border-top: 0.6pt dashed #a5b4fc; margin-top: 2mm; padding-top: 1.6mm; font-weight: 800;
  }
  .notes-box {
    border: 0.6pt solid #e2e8f0; background: #f8fafc; border-radius: 2mm;
    padding: 2.2mm 3mm; margin-top: 4mm; font-size: 8.4pt; white-space: pre-line;
  }
  table.t.bookings { font-size: 8pt; }
  table.t.bookings td { padding: 1.3mm 1.4mm; }
  table.t tr.unpaid td { background: #fff1f2; color: #881337; font-weight: 700; }
`;

export function buildShiftReportDocument(data: ShiftReportData): string {
  const { isEn, clinic } = data;

  const summaryCells = [
    { lbl: L(isEn, 'عهدة الافتتاح (كاش بداية)', 'Opening float (start cash)'), val: printMoney(data.startCash, isEn), cls: '' },
    { lbl: L(isEn, 'إجمالي المقبوضات (الوارد)', 'Total receipts (income)'), val: printMoney(data.totalRevenue, isEn), cls: 'green' },
    { lbl: L(isEn, 'إجمالي المصاريف المخصومة', 'Total deducted expenses'), val: printMoney(data.expensesTotal, isEn, { negative: true }), cls: 'red' },
    { lbl: L(isEn, 'الأقساط والمتبقي بالذمة', 'Installments & outstanding'), val: printMoney(data.remainingRevenue, isEn), cls: 'amber', hi: true },
    { lbl: L(isEn, 'صافي الإيراد المحصل', 'Net collected revenue'), val: printMoney(data.netRevenue, isEn), cls: 'indigo' },
  ]
    .map(
      (c) => `<div class="cell${c.hi ? ' hi' : ''}">
        <span class="lbl">${escapeHtml(c.lbl)}</span>
        <span class="val ${c.cls}">${escapeHtml(c.val)}</span>
      </div>`,
    )
    .join('');

  const methodRows = data.methods
    .map(
      (m) => `<tr${m.isCash ? ' style="background:#fffbeb;font-weight:700"' : ''}>
        <td>${escapeHtml(m.label)}</td>
        <td class="num">${escapeHtml(printMoney(m.revenue, isEn))}</td>
        <td class="num">${escapeHtml(printMoney(m.expense, isEn, { negative: true }))}</td>
        <td class="num">${escapeHtml(printMoney(m.net, isEn))}</td>
      </tr>`,
    )
    .join('');

  const totals = data.methods.reduce(
    (acc, m) => ({ revenue: acc.revenue + m.revenue, expense: acc.expense + m.expense, net: acc.net + m.net }),
    { revenue: 0, expense: 0, net: 0 },
  );

  const expenseSection = data.expenses.length
    ? `<div class="section keep">
        <div class="section-title">${escapeHtml(L(isEn, `المصاريف المخصومة بالوردية (${printNumber(data.expenses.length)} بند)`, `Deducted shift expenses (${printNumber(data.expenses.length)} items)`))}</div>
        <table class="t">
          <thead>
            <tr>
              <th>${escapeHtml(L(isEn, 'بيان المصروف', 'Expense description'))}</th>
              <th class="center" style="width:26mm">${escapeHtml(L(isEn, 'الفئة', 'Category'))}</th>
              <th class="center" style="width:26mm">${escapeHtml(L(isEn, 'طريقة الخصم', 'Deduction method'))}</th>
              <th class="num" style="width:26mm">${escapeHtml(L(isEn, 'المبلغ', 'Amount'))}</th>
            </tr>
          </thead>
          <tbody>
            ${data.expenses
              .map(
                (e) => `<tr>
                  <td>${escapeHtml(e.title)}</td>
                  <td class="center">${escapeHtml(e.category || L(isEn, 'عام', 'General'))}</td>
                  <td class="center">${escapeHtml(e.method)}</td>
                  <td class="num">${escapeHtml(printMoney(e.amount, isEn, { negative: true }))}</td>
                </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>`
    : '';

  const bookingRows = data.bookings.length
    ? data.bookings
        .map(
          (b) => `<tr${b.unpaid ? ' class="unpaid"' : ''}>
            <td>${escapeHtml(b.time)}</td>
            <td>${escapeHtml(b.patientName)}</td>
            <td>${escapeHtml(b.treatment)}</td>
            <td class="center">${escapeHtml(b.method)}</td>
            <td class="num">${escapeHtml(printMoney(b.price, isEn))}</td>
            <td class="num">${escapeHtml(printMoney(b.paid, isEn))}</td>
            <td class="num">${escapeHtml(printMoney(b.remaining, isEn))}</td>
          </tr>`,
        )
        .join('')
    : `<tr><td colspan="7" class="center muted">${escapeHtml(L(isEn, 'لا توجد حجوزات أو مدفوعات مسجلة في هذه الوردية', 'No bookings or payments recorded in this shift'))}</td></tr>`;

  const discrepancyText =
    Number(data.discrepancy) === 0
      ? L(isEn, 'مطابق تماماً (0)', 'Exact match (0)')
      : Number(data.discrepancy) > 0
        ? `${L(isEn, 'زيادة:', 'Surplus:')} ${printMoney(data.discrepancy, isEn)}`
        : `${L(isEn, 'عجز:', 'Deficit:')} ${printMoney(Math.abs(Number(data.discrepancy) || 0), isEn)}`;

  const discrepancyColor =
    Number(data.discrepancy) === 0 ? '#047857' : Number(data.discrepancy) < 0 ? '#be123c' : '#3730a3';

  const cashMethod = data.methods.find((m) => m.isCash);
  const cashIn = Number(cashMethod?.revenue) || 0;
  const cashOut = Number(cashMethod?.expense) || 0;

  const closedLine = data.isClosed && data.closedAt
    ? `${escapeHtml(L(isEn, 'توقيت الإغلاق:', 'Closed at:'))} <b>${escapeHtml(data.closedAt)}</b>`
    : `<b>${escapeHtml(L(isEn, 'الوردية لم تُقفل بعد', 'Shift not closed yet'))}</b>`;

  const body = `
  <div class="doc">
    <div class="hdr">
      <div class="hdr-main">
        <div class="clinic-name">${escapeHtml(clinicName(clinic, isEn))}</div>
        ${clinicSubtitle(clinic, isEn) ? `<div class="clinic-sub">${escapeHtml(clinicSubtitle(clinic, isEn))}</div>` : ''}
        ${contactLines(clinic, isEn)}
      </div>
      <div class="hdr-meta">
        <span class="badge">${escapeHtml(L(isEn, 'تقرير إغلاق ومطابقة الوردية', 'Shift Closing & Reconciliation Report'))}</span>
        <div style="margin-top:1.6mm">${escapeHtml(L(isEn, 'تاريخ اليومية:', 'Business date:'))} <b>${escapeHtml(data.businessDate || '')}</b></div>
        <div>${closedLine}</div>
        <div>${escapeHtml(L(isEn, 'الكاشير / المسؤول:', 'Cashier / operator:'))} <b>${escapeHtml(data.cashier || '')}</b></div>
      </div>
    </div>

    <div class="summary keep">
      <div class="cell" style="grid-column:1/-1;background:transparent;border:none;padding:0 0 1mm 0">
        <span class="lbl">${escapeHtml(L(isEn, 'ملخص الأداء المالي والربحية للوردية', 'Shift financial performance summary'))}</span>
      </div>
      ${summaryCells}
    </div>

    <div class="section keep">
      <div class="section-title">${escapeHtml(L(isEn, 'تحليل المقبوضات والمصاريف والصافي حسب طريقة الدفع', 'Receipts, expenses & net by payment method'))}</div>
      <table class="t">
        <thead>
          <tr>
            <th>${escapeHtml(L(isEn, 'طريقة الدفع', 'Payment method'))}</th>
            <th class="num" style="width:30mm">${escapeHtml(L(isEn, 'إجمالي الوارد', 'Total in'))}</th>
            <th class="num" style="width:30mm">${escapeHtml(L(isEn, 'إجمالي المصاريف', 'Total expenses'))}</th>
            <th class="num" style="width:30mm">${escapeHtml(L(isEn, 'الصافي المحصل', 'Net collected'))}</th>
          </tr>
        </thead>
        <tbody>${methodRows}</tbody>
        <tfoot>
          <tr style="background:#e2e8f0;font-weight:900">
            <td>${escapeHtml(L(isEn, 'الإجمالي الكلي للوردية', 'Overall shift total'))}</td>
            <td class="num">${escapeHtml(printMoney(totals.revenue, isEn))}</td>
            <td class="num">${escapeHtml(printMoney(totals.expense, isEn, { negative: true }))}</td>
            <td class="num">${escapeHtml(printMoney(totals.net, isEn))}</td>
          </tr>
        </tfoot>
      </table>
    </div>

    <div class="recon keep">
      <div class="section-title" style="margin:0">${escapeHtml(L(isEn, 'معادلة مطابقة الخزنة النقدية الكاش بالدرج', 'Cash drawer reconciliation'))}</div>
      <div class="recon-grid">
        <div><span class="lbl">${escapeHtml(L(isEn, 'عهدة الافتتاح:', 'Opening float:'))}</span><span class="val">${escapeHtml(printMoney(data.startCash, isEn))}</span></div>
        <div><span class="lbl">${escapeHtml(L(isEn, '+ المقبوضات الكاش:', '+ Cash receipts:'))}</span><span class="val" style="color:#047857">${cashIn > 0 ? '+' : ''}${escapeHtml(printMoney(cashIn, isEn))}</span></div>
        <div><span class="lbl">${escapeHtml(L(isEn, '- مصاريف الكاش المخصومة:', '- Deducted cash expenses:'))}</span><span class="val" style="color:#be123c">${escapeHtml(printMoney(cashOut, isEn, { negative: true }))}</span></div>
      </div>
      <div class="recon-status">
        <span>${escapeHtml(L(isEn, 'الكاش المتوقع بالدرج:', 'Expected drawer cash:'))} ${escapeHtml(printMoney(data.expectedCash, isEn))}</span>
        <span>${escapeHtml(L(isEn, 'الكاش الفعلي بالدرج:', 'Actual drawer cash:'))} ${escapeHtml(printMoney(data.actualCash, isEn))}</span>
        <span style="color:${discrepancyColor}">${escapeHtml(L(isEn, 'حالة المطابقة:', 'Reconciliation:'))} ${escapeHtml(discrepancyText)}</span>
      </div>
    </div>

    ${expenseSection}

    <div class="section">
      <div class="section-title">${escapeHtml(L(isEn, `تفاصيل الحجوزات والمدفوعات المحصلة من المرضى بالوردية (${printNumber(data.bookings.length)})`, `Shift bookings & patient payments (${printNumber(data.bookings.length)})`))}</div>
      <table class="t bookings">
        <thead>
          <tr>
            <th style="width:16mm">${escapeHtml(L(isEn, 'الوقت', 'Time'))}</th>
            <th style="width:28mm">${escapeHtml(L(isEn, 'اسم المريض', 'Patient name'))}</th>
            <th>${escapeHtml(L(isEn, 'نوع العلاج / الإجراء', 'Treatment / procedure'))}</th>
            <th class="center" style="width:20mm">${escapeHtml(L(isEn, 'طريقة الدفع', 'Payment method'))}</th>
            <th class="num" style="width:20mm">${escapeHtml(L(isEn, 'التكلفة', 'Total cost'))}</th>
            <th class="num" style="width:20mm">${escapeHtml(L(isEn, 'المحصل', 'Collected'))}</th>
            <th class="num" style="width:20mm">${escapeHtml(L(isEn, 'المتبقي', 'Remaining'))}</th>
          </tr>
        </thead>
        <tbody>${bookingRows}</tbody>
      </table>
    </div>

    ${data.notes ? `<div class="notes-box keep"><b>${escapeHtml(L(isEn, 'ملاحظات الوردية ومذكرة الخزنة:', 'Shift notes & cash notes:'))}</b>\n${escapeHtml(data.notes)}</div>` : ''}

    <div class="sign keep">
      <div><span class="sign-label">${escapeHtml(L(isEn, 'توقيع مسؤول الكاشير / السكرتارية', 'Cashier / reception signature'))}</span><span class="sign-line"></span></div>
      <div class="stamp"><span class="sign-label">${escapeHtml(L(isEn, 'توقيع طبيب / مدير العيادة', 'Doctor / clinic manager signature'))}</span><span class="sign-line"></span></div>
      <div class="meta">${escapeHtml(L(isEn, 'طبع بتاريخ:', 'Printed:'))}<br>${escapeHtml(data.printedAt)}</div>
    </div>
  </div>`;

  return buildPrintDocument({
    title: L(isEn, 'تقرير إغلاق ومطابقة الوردية', 'Shift Closing & Reconciliation Report'),
    language: isEn ? 'en' : 'ar',
    paper: 'A4',
    css: SHIFT_CSS,
    body,
  });
}

/* ------------------------------------------------------------------ *
 * Lab work order, patient statement, outstanding dues, returns log.
 * Same pipeline as the documents above: one self-contained HTML string,
 * embedded font, no network, row-safe tables, Arabic and English.
 * ------------------------------------------------------------------ */

export interface LabOrderPrintData {
  isEn: boolean;
  clinic: PrintClinic;
  printedAt: string;
  patientName: string;
  patientPhone?: string;
  doctorName?: string;
  labName: string;
  workType: string;
  toothNumbers?: string;
  shade?: string;
  sentDate?: string;
  expectedDate?: string;
  statusLabel: string;
  notes?: string;
  cost: number;
  paid: number;
  remaining: number;
  paymentStatus: 'paid' | 'partial' | 'unpaid';
}

export function buildLabOrderDocument(data: LabOrderPrintData): string {
  const { isEn, clinic } = data;
  const statusTone =
    data.paymentStatus === 'paid' ? '#047857' : data.paymentStatus === 'partial' ? '#1d4ed8' : '#b45309';
  const statusLabel =
    data.paymentStatus === 'paid'
      ? L(isEn, 'مدفوع', 'Paid')
      : data.paymentStatus === 'partial'
        ? L(isEn, 'مدفوع جزئياً', 'Part paid')
        : L(isEn, 'غير مدفوع', 'Unpaid');

  const fields: Array<[string, string]> = [
    [L(isEn, 'المريض:', 'Patient:'), data.patientName || ''],
    [L(isEn, 'الهاتف:', 'Phone:'), data.patientPhone || L(isEn, 'غير مسجل', 'Not recorded')],
    [L(isEn, 'الطبيب المعالج:', 'Treating doctor:'), data.doctorName || ''],
    [L(isEn, 'المعمل:', 'Laboratory:'), data.labName || ''],
    [L(isEn, 'نوع العمل:', 'Work type:'), data.workType || ''],
    [L(isEn, 'أرقام الأسنان:', 'Tooth numbers:'), data.toothNumbers || '—'],
    [L(isEn, 'اللون / الخامة:', 'Shade / material:'), data.shade || '—'],
    [L(isEn, 'تاريخ الإرسال:', 'Date sent:'), data.sentDate || '—'],
    [L(isEn, 'الاستلام المتوقع:', 'Expected return:'), data.expectedDate || '—'],
    [L(isEn, 'حالة الأمر:', 'Order status:'), data.statusLabel || ''],
  ];

  const body = `
  <div class="doc">
    <div class="hdr">
      <div class="hdr-main">
        <div class="clinic-name">${escapeHtml(clinicName(clinic, isEn))}</div>
        ${clinicSubtitle(clinic, isEn) ? `<div class="clinic-sub">${escapeHtml(clinicSubtitle(clinic, isEn))}</div>` : ''}
        ${contactLines(clinic, isEn)}
      </div>
      ${logoBlock(clinic)}
    </div>

    <div class="doc-title">${escapeHtml(L(isEn, 'ورقة المعمل', 'Lab Work Order'))}</div>
    <div class="doc-sub">${escapeHtml(L(isEn, 'أمر شغل تركيبات — يُسلَّم مع الحالة إلى المعمل', 'Restoration work order — handed to the laboratory with the case'))}</div>

    <div class="kv">
      ${fields.map(([k, v]) => `<div><span class="k">${escapeHtml(k)}</span> <span class="v" dir="auto">${escapeHtml(v)}</span></div>`).join('')}
    </div>

    <div class="box" style="min-height:16mm">
      <div class="box-title">${escapeHtml(L(isEn, 'وصف العمل وملاحظات المعمل', 'Work description & lab notes'))}</div>
      ${data.notes && data.notes.trim() !== ''
        ? `<div dir="auto">${escapeHtml(data.notes)}</div>`
        : `<div class="muted">${escapeHtml(L(isEn, 'لا توجد ملاحظات مسجلة على هذا الأمر.', 'No notes recorded on this order.'))}</div>`}
    </div>

    <div class="box" style="margin-top:3mm">
      <div class="box-title">${escapeHtml(L(isEn, 'حساب المعمل', 'Laboratory account'))}</div>
      <div class="totals" style="width:100%;margin-top:0">
        <div class="row"><span>${escapeHtml(L(isEn, 'حالة الدفع', 'Payment status'))}</span><span style="font-weight:800;color:${statusTone}">${escapeHtml(statusLabel)}</span></div>
        <div class="row"><span>${escapeHtml(L(isEn, 'تكلفة التركيبة', 'Restoration cost'))}</span><span>${escapeHtml(printMoney(data.cost, isEn))}</span></div>
        <div class="row paid"><span>${escapeHtml(L(isEn, 'المدفوع للمعمل', 'Paid to the lab'))}</span><span>${escapeHtml(printMoney(data.paid, isEn))}</span></div>
        <div class="row due"><span>${escapeHtml(L(isEn, 'المتبقي للمعمل', 'Remaining to the lab'))}</span><span>${escapeHtml(printMoney(data.remaining, isEn))}</span></div>
      </div>
    </div>

    <div class="sign">
      <div><span class="sign-label">${escapeHtml(L(isEn, 'توقيع الطبيب', 'Doctor signature'))}</span><span class="sign-line"></span></div>
      <div><span class="sign-label">${escapeHtml(L(isEn, 'توقيع / ختم المعمل', 'Laboratory signature & stamp'))}</span><span class="sign-line"></span></div>
      <div class="meta">${escapeHtml(L(isEn, 'طُبع في', 'Printed'))}<br>${escapeHtml(data.printedAt)}</div>
    </div>
  </div>`;

  return buildPrintDocument({
    title: L(isEn, 'ورقة المعمل', 'Lab Work Order'),
    language: isEn ? 'en' : 'ar',
    paper: 'A5',
    body,
  });
}

export interface StatementPrintRow {
  /** Sortable ISO date (YYYY-MM-DD); rows are ordered by it. */
  sortKey?: string;
  /** Display date. */
  date: string;
  description: string;
  charge: number;
  paid: number;
}

export interface PatientStatementPrintData {
  isEn: boolean;
  clinic: PrintClinic;
  printedAt: string;
  patientName: string;
  patientPhone?: string;
  fileNumber?: string;
  periodLabel: string;
  sessionsCount: number;
  rows: StatementPrintRow[];
}

export function buildPatientStatementDocument(data: PatientStatementPrintData): string {
  const { isEn, clinic } = data;
  const ordered = [...data.rows].sort((a, b) =>
    String(a.sortKey || '').localeCompare(String(b.sortKey || '')),
  );

  let balance = 0;
  const body_rows = ordered
    .map((r) => {
      balance += (Number(r.charge) || 0) - (Number(r.paid) || 0);
      return `<tr>
        <td class="center" dir="auto">${escapeHtml(r.date)}</td>
        <td dir="auto">${escapeHtml(r.description)}</td>
        <td class="num">${r.charge ? escapeHtml(printMoney(r.charge, isEn)) : '—'}</td>
        <td class="num">${r.paid ? escapeHtml(printMoney(r.paid, isEn)) : '—'}</td>
        <td class="num">${escapeHtml(printMoney(balance, isEn))}</td>
      </tr>`;
    })
    .join('');

  const charged = ordered.reduce((s, r) => s + (Number(r.charge) || 0), 0);
  const paid = ordered.reduce((s, r) => s + (Number(r.paid) || 0), 0);

  const patientFields: Array<[string, string]> = [
    [L(isEn, 'المريض:', 'Patient:'), data.patientName || ''],
    [L(isEn, 'الهاتف:', 'Phone:'), data.patientPhone || L(isEn, 'غير مسجل', 'Not recorded')],
  ];
  if (data.fileNumber && data.fileNumber.trim() !== '') {
    patientFields.push([L(isEn, 'رقم الملف:', 'File no.:'), data.fileNumber]);
  }
  patientFields.push([L(isEn, 'عدد الجلسات:', 'Sessions:'), printNumber(data.sessionsCount)]);

  const body = `
  <div class="doc">
    <div class="hdr">
      <div class="hdr-main">
        <div class="clinic-name">${escapeHtml(clinicName(clinic, isEn))}</div>
        ${clinicSubtitle(clinic, isEn) ? `<div class="clinic-sub">${escapeHtml(clinicSubtitle(clinic, isEn))}</div>` : ''}
        ${contactLines(clinic, isEn)}
      </div>
      ${logoBlock(clinic)}
    </div>

    <div class="doc-title">${escapeHtml(L(isEn, 'كشف حساب مريض', 'Patient Statement'))}</div>
    <div class="doc-sub">${escapeHtml(data.periodLabel)}</div>

    <div class="kv">
      ${patientFields.map(([k, v]) => `<div><span class="k">${escapeHtml(k)}</span> <span class="v" dir="auto">${escapeHtml(v)}</span></div>`).join('')}
    </div>

    <table class="t">
      <thead><tr>
        <th style="width:22mm" class="center">${escapeHtml(L(isEn, 'التاريخ', 'Date'))}</th>
        <th>${escapeHtml(L(isEn, 'البيان', 'Description'))}</th>
        <th style="width:26mm" class="num">${escapeHtml(L(isEn, 'مدين', 'Charged'))}</th>
        <th style="width:26mm" class="num">${escapeHtml(L(isEn, 'دائن (مدفوع)', 'Paid'))}</th>
        <th style="width:26mm" class="num">${escapeHtml(L(isEn, 'الرصيد', 'Balance'))}</th>
      </tr></thead>
      <tbody>${body_rows || `<tr><td colspan="5" class="center muted">${escapeHtml(L(isEn, 'لا توجد حركات في هذه الفترة', 'No activity in this period'))}</td></tr>`}</tbody>
    </table>

    <div class="totals">
      <div class="row"><span>${escapeHtml(L(isEn, 'إجمالي المستحق', 'Total charged'))}</span><span>${escapeHtml(printMoney(charged, isEn))}</span></div>
      <div class="row paid"><span>${escapeHtml(L(isEn, 'إجمالي المدفوع', 'Total paid'))}</span><span>${escapeHtml(printMoney(paid, isEn))}</span></div>
      <div class="row due"><span>${escapeHtml(L(isEn, 'المتبقي', 'Remaining'))}</span><span>${escapeHtml(printMoney(charged - paid, isEn))}</span></div>
    </div>

    <div class="sign">
      <div><span class="sign-label">${escapeHtml(L(isEn, 'توقيع الاستقبال', 'Reception signature'))}</span><span class="sign-line"></span></div>
      <div><span class="sign-label">${escapeHtml(L(isEn, 'توقيع الطبيب', 'Doctor signature'))}</span><span class="sign-line"></span></div>
      <div class="meta">${escapeHtml(L(isEn, 'طُبع في', 'Printed'))}<br>${escapeHtml(data.printedAt)}</div>
    </div>
  </div>`;

  return buildPrintDocument({
    title: L(isEn, 'كشف حساب مريض', 'Patient Statement'),
    language: isEn ? 'en' : 'ar',
    paper: 'A4',
    body,
  });
}

export interface DuesPrintRow {
  patientName: string;
  phone?: string;
  sessionDate?: string;
  total: number;
  paid: number;
  remaining: number;
}

export interface DuesPrintData {
  isEn: boolean;
  clinic: PrintClinic;
  printedAt: string;
  periodLabel: string;
  rows: DuesPrintRow[];
}

export function buildDuesDocument(data: DuesPrintData): string {
  const { isEn, clinic } = data;
  const rows = [...data.rows].sort((a, b) => (Number(b.remaining) || 0) - (Number(a.remaining) || 0));
  const totalDue = rows.reduce((s, r) => s + (Number(r.remaining) || 0), 0);
  const totalCharged = rows.reduce((s, r) => s + (Number(r.total) || 0), 0);
  const totalPaid = rows.reduce((s, r) => s + (Number(r.paid) || 0), 0);

  const body_rows = rows
    .map(
      (r, i) => `<tr>
        <td class="center">${i + 1}</td>
        <td dir="auto">${escapeHtml(r.patientName)}</td>
        <td class="center">${escapeHtml(r.phone || '—')}</td>
        <td class="center">${escapeHtml(r.sessionDate || '—')}</td>
        <td class="num">${escapeHtml(printMoney(r.total, isEn))}</td>
        <td class="num">${escapeHtml(printMoney(r.paid, isEn))}</td>
        <td class="num"><b>${escapeHtml(printMoney(r.remaining, isEn))}</b></td>
      </tr>`,
    )
    .join('');

  const body = `
  <div class="doc">
    <div class="hdr">
      <div class="hdr-main">
        <div class="clinic-name">${escapeHtml(clinicName(clinic, isEn))}</div>
        ${clinicSubtitle(clinic, isEn) ? `<div class="clinic-sub">${escapeHtml(clinicSubtitle(clinic, isEn))}</div>` : ''}
        ${contactLines(clinic, isEn)}
      </div>
      ${logoBlock(clinic)}
    </div>

    <div class="doc-title">${escapeHtml(L(isEn, 'كشف المستحقات', 'Outstanding Installments'))}</div>
    <div class="doc-sub">${escapeHtml(data.periodLabel)}</div>

    <div class="kv">
      <div><span class="k">${escapeHtml(L(isEn, 'عدد المرضى:', 'Patients:'))}</span> <span class="v">${escapeHtml(printNumber(rows.length))}</span></div>
      <div><span class="k">${escapeHtml(L(isEn, 'إجمالي المستحقات:', 'Total outstanding:'))}</span> <span class="v">${escapeHtml(printMoney(totalDue, isEn))}</span></div>
    </div>

    <table class="t">
      <thead><tr>
        <th style="width:10mm" class="center">#</th>
        <th>${escapeHtml(L(isEn, 'اسم المريض', 'Patient'))}</th>
        <th style="width:26mm" class="center">${escapeHtml(L(isEn, 'الهاتف', 'Phone'))}</th>
        <th style="width:24mm" class="center">${escapeHtml(L(isEn, 'تاريخ الجلسة', 'Session date'))}</th>
        <th style="width:26mm" class="num">${escapeHtml(L(isEn, 'إجمالي الجلسة', 'Session total'))}</th>
        <th style="width:24mm" class="num">${escapeHtml(L(isEn, 'المدفوع', 'Paid'))}</th>
        <th style="width:26mm" class="num">${escapeHtml(L(isEn, 'المتبقي', 'Remaining'))}</th>
      </tr></thead>
      <tbody>${body_rows || `<tr><td colspan="7" class="center muted">${escapeHtml(L(isEn, 'لا توجد مستحقات في هذه الفترة', 'No outstanding balances in this period'))}</td></tr>`}</tbody>
      ${rows.length ? `<tfoot><tr>
        <td colspan="4" style="text-align:start;font-weight:800">${escapeHtml(L(isEn, 'الإجمالي المستحق', 'Total outstanding'))}</td>
        <td class="num">${escapeHtml(printMoney(totalCharged, isEn))}</td>
        <td class="num">${escapeHtml(printMoney(totalPaid, isEn))}</td>
        <td class="num"><b>${escapeHtml(printMoney(totalDue, isEn))}</b></td>
      </tr></tfoot>` : ''}
    </table>

    <div class="foot-note">${escapeHtml(L(isEn, 'يشمل المرضى الذين عليهم متبقي على جلسات مكتملة فقط، مرتبين بالأكبر مستحقاً.', 'Includes only patients with a balance on completed sessions, largest balance first.'))}</div>

    <div class="sign">
      <div><span class="sign-label">${escapeHtml(L(isEn, 'توقيع الاستقبال', 'Reception signature'))}</span><span class="sign-line"></span></div>
      <div><span class="sign-label">${escapeHtml(L(isEn, 'توقيع مدير العيادة', 'Clinic manager signature'))}</span><span class="sign-line"></span></div>
      <div class="meta">${escapeHtml(L(isEn, 'طُبع في', 'Printed'))}<br>${escapeHtml(data.printedAt)}</div>
    </div>
  </div>`;

  return buildPrintDocument({
    title: L(isEn, 'كشف المستحقات', 'Outstanding Installments'),
    language: isEn ? 'en' : 'ar',
    paper: 'A4',
    body,
  });
}

export interface ReturnsPrintRow {
  at: string;
  patientName: string;
  kind: string;
  amount: number;
  staff?: string;
  role?: string;
  reason?: string;
}

export interface ReturnsLogPrintData {
  isEn: boolean;
  clinic: PrintClinic;
  printedAt: string;
  periodLabel: string;
  typeLabel: string;
  refundTotal: number;
  rows: ReturnsPrintRow[];
}

export function buildReturnsLogDocument(data: ReturnsLogPrintData): string {
  const { isEn, clinic } = data;

  const body_rows = data.rows
    .map(
      (r) => `<tr>
        <td class="center" dir="auto">${escapeHtml(r.at)}</td>
        <td dir="auto">${escapeHtml(r.patientName)}</td>
        <td class="center" dir="auto">${escapeHtml(r.kind)}</td>
        <td class="num">${escapeHtml(printMoney(r.amount, isEn))}</td>
        <td class="center" dir="auto">${escapeHtml(r.staff || '')}${r.role ? ` <span class="muted">(${escapeHtml(r.role)})</span>` : ''}</td>
        <td dir="auto">${escapeHtml(r.reason || '—')}</td>
      </tr>`,
    )
    .join('');

  const body = `
  <div class="doc">
    <div class="hdr">
      <div class="hdr-main">
        <div class="clinic-name">${escapeHtml(clinicName(clinic, isEn))}</div>
        ${clinicSubtitle(clinic, isEn) ? `<div class="clinic-sub">${escapeHtml(clinicSubtitle(clinic, isEn))}</div>` : ''}
        ${contactLines(clinic, isEn)}
      </div>
      ${logoBlock(clinic)}
    </div>

    <div class="doc-title">${escapeHtml(L(isEn, 'سجل المرتجعات', 'Returns Log'))}</div>
    <div class="doc-sub">${escapeHtml(data.periodLabel)} — ${escapeHtml(data.typeLabel)}</div>

    <div class="kv">
      <div><span class="k">${escapeHtml(L(isEn, 'عدد العمليات:', 'Operations:'))}</span> <span class="v">${escapeHtml(printNumber(data.rows.length))}</span></div>
      <div><span class="k">${escapeHtml(L(isEn, 'إجمالي المبالغ المستردة فعلياً:', 'Actual refunds total:'))}</span> <span class="v">${escapeHtml(printMoney(data.refundTotal, isEn))}</span></div>
    </div>

    <table class="t">
      <thead><tr>
        <th style="width:28mm" class="center">${escapeHtml(L(isEn, 'التاريخ والوقت', 'Date & time'))}</th>
        <th style="width:34mm">${escapeHtml(L(isEn, 'المريض', 'Patient'))}</th>
        <th style="width:22mm" class="center">${escapeHtml(L(isEn, 'نوع العملية', 'Operation'))}</th>
        <th style="width:22mm" class="num">${escapeHtml(L(isEn, 'المبلغ', 'Amount'))}</th>
        <th style="width:32mm" class="center">${escapeHtml(L(isEn, 'تمت بواسطة', 'Performed by'))}</th>
        <th>${escapeHtml(L(isEn, 'السبب', 'Reason'))}</th>
      </tr></thead>
      <tbody>${body_rows || `<tr><td colspan="6" class="center muted">${escapeHtml(L(isEn, 'لا توجد عمليات في هذه الفترة', 'No operations in this range'))}</td></tr>`}</tbody>
    </table>

    <div class="box">
      <div class="box-title">${escapeHtml(L(isEn, 'إجمالي الفترة', 'Period total'))}</div>
      <div style="display:flex;justify-content:space-between;gap:6mm">
        <span class="muted">${escapeHtml(L(isEn, 'الاسترداد الفعلي فقط يحرّك الدرج، والإلغاء وحده لا يُحتسب في الإجمالي.', 'Only actual refunds move cash; a cancellation alone is not counted.'))}</span>
        <b>${escapeHtml(printMoney(data.refundTotal, isEn))}</b>
      </div>
    </div>

    <div class="sign">
      <div><span class="sign-label">${escapeHtml(L(isEn, 'توقيع المسؤول', 'Officer signature'))}</span><span class="sign-line"></span></div>
      <div><span class="sign-label">${escapeHtml(L(isEn, 'توقيع مدير العيادة', 'Clinic manager signature'))}</span><span class="sign-line"></span></div>
      <div class="meta">${escapeHtml(L(isEn, 'طُبع في', 'Printed'))}<br>${escapeHtml(data.printedAt)}</div>
    </div>
  </div>`;

  return buildPrintDocument({
    title: L(isEn, 'سجل المرتجعات', 'Returns Log'),
    language: isEn ? 'en' : 'ar',
    paper: 'A4',
    body,
  });
}
