import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import type { MonthTotals } from "./npsi-funding.rules.js";

// NPSI Funding PDFs: a member's receipt for an approved contribution, and the admin's yearly report. Noto Sans (with ₹)
// and Noto Sans Devanagari for Hindi names, the fonts shipped for the Sagun cards and certificates.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthName = (month: number): string => MONTHS[month - 1] ?? String(month);
export const rupees = (value: number): string => `₹${Math.round(value).toLocaleString("en-IN")}`;
const MAROON = "#7A1F2B";
const GOLD = "#B8860B";
const INK = "#1F2933";
const MUTED = "#52606D";

let fontDir: string | null = null;
const fonts = (): string => {
  if (fontDir) return fontDir;
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    for (const candidate of [path.join(dir, "assets", "sagun-cards", "fonts"), path.join(dir, "src", "assets", "sagun-cards", "fonts")])
      if (existsSync(path.join(candidate, "NotoSans-Regular.ttf"))) {
        fontDir = candidate;
        return candidate;
      }
    dir = path.dirname(dir);
  }
  throw new Error("NPSI Funding PDF fonts not found (src/assets/sagun-cards/fonts).");
};
const cache = new Map<string, Buffer>();
const font = (file: string): Buffer => {
  if (!cache.has(file)) cache.set(file, readFileSync(path.join(fonts(), file)));
  return cache.get(file) as Buffer;
};

const DEVANAGARI = /[ऀ-ॿ]/;
const newDoc = (layout: "portrait" | "landscape" = "portrait") => {
  const doc = new PDFDocument({ size: "A4", layout, margin: 40, info: { Title: "NPSI Funding", Author: "NPS Indore" } });
  doc.registerFont("lat", font("NotoSans-Regular.ttf"));
  doc.registerFont("lat-bold", font("NotoSans-Bold.ttf"));
  doc.registerFont("dev", font("NotoSansDevanagari-Regular.ttf"));
  doc.registerFont("dev-bold", font("NotoSansDevanagari-Bold.ttf"));
  return doc;
};
// Picks the font for a value: Devanagari text (a Hindi name) needs its own font.
const use = (doc: PDFKit.PDFDocument, value: string, bold = false, size = 10) =>
  doc.font(`${DEVANAGARI.test(value) ? "dev" : "lat"}${bold ? "-bold" : ""}`).fontSize(size);

const finish = (doc: PDFKit.PDFDocument): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.end();
  });

export interface ReceiptData {
  reference: string;
  memberName: string;
  membershipId: string | null;
  familyId: string | null;
  mobile: string | null;
  amount: number;
  refundedAmount: number;
  periodYear: number;
  periodMonth: number;
  gatewayPaymentId: string | null;
  gatewayOrderId: string | null;
  paymentMethod: string | null;
  paidAt: Date | null;
  approvedAt: Date | null;
  purpose: string;
  note: string;
  testMode: boolean;
}

const istDateTime = (value: Date | null): string =>
  value
    ? `${new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(value)} IST`
    : "—";

export const receiptPdf = (data: ReceiptData): Promise<Buffer> => {
  const doc = newDoc();
  const width = doc.page.width - 80;
  doc.rect(40, 40, width, 70).fill(MAROON);
  doc.fillColor("#FFFFFF");
  use(doc, "NPS Indore", true, 20).text("NPS Indore", 56, 54);
  use(doc, "x", false, 10).text("NPSI Funding — Monthly Contribution Receipt", 56, 82);
  doc.fillColor(INK);
  let y = 130;
  use(doc, "x", true, 12).text(`Receipt ${data.reference}`, 40, y);
  if (data.testMode) {
    doc.fillColor("#B42318");
    use(doc, "x", true, 10).text("TEST MODE — no real money was collected", 40, y, { width, align: "right" });
    doc.fillColor(INK);
  }
  y += 28;
  const net = data.amount - data.refundedAmount;
  const rows: [string, string][] = [
    ["Received from", data.memberName],
    ["Member ID", data.membershipId || "—"],
    ["Family ID", data.familyId || "—"],
    ["Mobile", data.mobile ? `+91 ${data.mobile}` : "—"],
    ["Contribution for", `${monthName(data.periodMonth)} ${data.periodYear}`],
    ["Purpose", data.purpose],
    ["Amount", rupees(data.amount)],
    ...(data.refundedAmount > 0
      ? ([
          ["Refunded", rupees(data.refundedAmount)],
          ["Net contribution", rupees(net)],
        ] as [string, string][])
      : []),
    ["Payment method", data.paymentMethod ? data.paymentMethod.toUpperCase() : "Online"],
    ["Gateway payment ID", data.gatewayPaymentId || "—"],
    ["Gateway order ID", data.gatewayOrderId || "—"],
    ["Paid on", istDateTime(data.paidAt)],
    ["Approved on", istDateTime(data.approvedAt)],
  ];
  for (const [label, value] of rows) {
    doc.fillColor(MUTED);
    use(doc, label, false, 10).text(label, 40, y, { width: 170 });
    doc.fillColor(INK);
    use(doc, value, label === "Amount" || label === "Net contribution", label === "Amount" ? 13 : 10).text(value, 220, y, { width: width - 180 });
    y += label === "Amount" ? 26 : 22;
    doc
      .moveTo(40, y - 6)
      .lineTo(40 + width, y - 6)
      .strokeColor("#E4E7EB")
      .lineWidth(0.5)
      .stroke();
  }
  y += 14;
  doc.fillColor(GOLD);
  use(doc, data.note, true, 11).text(data.note, 40, y, { width });
  doc.fillColor(MUTED);
  use(doc, "x", false, 8).text(
    "This receipt is generated by the NPS Indore portal (npsindore.org) and is valid without a signature.",
    40,
    doc.page.height - 70,
    {
      width,
      align: "center",
    },
  );
  return finish(doc);
};

export interface ReportPdfData {
  year: number;
  months: MonthTotals[];
  total: Omit<MonthTotals, "month">;
  members: { name: string; membershipId: string | null; familyId: string | null; months: string[]; total: number }[];
  generatedAt: Date;
  testMode: boolean;
}

// Letters, not symbols: Noto Sans has no check-mark glyphs.
const STATE_MARK: Record<string, string> = { APPROVED: "A", PENDING: "P", REJECTED: "X", REFUNDED: "R", NOT_PAID: "-" };

export const reportPdf = (data: ReportPdfData): Promise<Buffer> => {
  const doc = newDoc("landscape");
  const width = doc.page.width - 80;
  const header = (title: string) => {
    doc.fillColor(MAROON);
    use(doc, title, true, 15).text(title, 40, 40);
    doc.fillColor(MUTED);
    use(doc, "x", false, 8).text(`Generated ${istDateTime(data.generatedAt)}${data.testMode ? " · TEST MODE" : ""}`, 40, 44, { width, align: "right" });
    doc.fillColor(INK);
  };
  header(`NPSI Funding — Report ${data.year}`);
  const cols = ["Month", "Approved", "Approved ₹", "Pending", "Pending ₹", "Rejected", "Refunded ₹", "Net ₹", "₹500 ×", "₹1,000 ×"];
  const colWidth = width / cols.length;
  let y = 76;
  const row = (cells: string[], bold = false, shade = false) => {
    if (shade) doc.rect(40, y - 3, width, 18).fill("#F5F0E6");
    doc.fillColor(INK);
    cells.forEach((cell, index) => {
      use(doc, cell, bold, 9).text(cell, 40 + index * colWidth + 4, y, { width: colWidth - 8, align: index === 0 ? "left" : "right", lineBreak: false });
    });
    y += 18;
  };
  row(cols, true, true);
  const line = (label: string, m: Omit<MonthTotals, "month">) => [
    label,
    String(m.approvedCount),
    rupees(m.approvedAmount),
    String(m.pendingCount),
    rupees(m.pendingAmount),
    String(m.rejectedCount),
    rupees(m.refundedAmount),
    rupees(m.netAmount),
    String(m.byAmount["500"]?.count ?? 0),
    String(m.byAmount["1000"]?.count ?? 0),
  ];
  for (const month of data.months) row(line(monthName(month.month), month));
  row(line("Total", data.total), true, true);

  // Member-wise: one row per member, a mark per month.
  doc.addPage();
  header(`NPSI Funding — Member-wise ${data.year}`);
  y = 76;
  const nameWidth = 200;
  const monthWidth = (width - nameWidth - 70) / 12;
  const memberHeader = () => {
    doc.rect(40, y - 3, width, 18).fill("#F5F0E6");
    doc.fillColor(INK);
    use(doc, "x", true, 9).text("Member", 44, y, { width: nameWidth - 8, lineBreak: false });
    MONTHS.forEach((name, index) => {
      use(doc, "x", true, 9).text(name.slice(0, 3), 40 + nameWidth + index * monthWidth, y, { width: monthWidth, align: "center", lineBreak: false });
    });
    use(doc, "x", true, 9).text("Net ₹", 40 + nameWidth + 12 * monthWidth, y, { width: 66, align: "right", lineBreak: false });
    y += 18;
  };
  memberHeader();
  for (const member of data.members) {
    if (y > doc.page.height - 60) {
      doc.addPage();
      y = 50;
      memberHeader();
    }
    const label = `${member.name}${member.membershipId ? ` (${member.membershipId})` : ""}`;
    use(doc, label, false, 8).text(label, 44, y, { width: nameWidth - 8, lineBreak: false, ellipsis: true });
    member.months.forEach((state, index) => {
      use(doc, "x", false, 9).text(STATE_MARK[state] ?? "-", 40 + nameWidth + index * monthWidth, y, { width: monthWidth, align: "center", lineBreak: false });
    });
    use(doc, "x", false, 8).text(rupees(member.total), 40 + nameWidth + 12 * monthWidth, y, { width: 66, align: "right", lineBreak: false });
    y += 16;
  }
  if (!data.members.length) use(doc, "x", false, 10).text("No contributions in this year.", 44, y);
  doc.fillColor(MUTED);
  use(doc, "x", false, 8).text("A approved   P paid, awaiting approval   X rejected   R refunded   - not paid", 40, doc.page.height - 50, { width });
  return finish(doc);
};
