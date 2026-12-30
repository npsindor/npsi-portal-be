import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import { splitRuns } from "../sagun-cards/sagun-card.pdf.js";

// The membership Registration Certificate (A4 landscape, vector, embedded Hindi + English fonts): cream page with a
// gold frame and blue ribbons, the Sangathan's logo, the "Registration Certificate" banner, the member's name, the
// registration date and number, a gold NPSI seal and the signatory. Uses the fonts and logo of the Sagun cards.

type Doc = PDFKit.PDFDocument;
export const PAGE: [number, number] = [841.89, 595.28];
const [W, H] = PAGE;
const C = {
  navy: "#1d2f78",
  navyDark: "#14215a",
  gold: "#c9962b",
  goldLight: "#f1d48a",
  goldDeep: "#a8741a",
  cream: "#fffaf0",
  red: "#b3151b",
  ink: "#1d2f78",
  muted: "#5b6491",
};

export interface CertificateData {
  name: string;
  number: string;
  date: Date;
  certifyLine: string;
  bodyLine1: string;
  bodyLine2: string;
  signatoryTitle: string;
  signatoryName?: string | null;
  sangathan: string;
  website: string;
  // The same design serves other certificates (owner, 2026-12-30: Blood Donation Certificate): banner title and the
  // two box labels. Default: the Registration Certificate.
  title?: string;
  dateLabel?: string;
  numberLabel?: string;
}

// ---------- assets (shared with the Sagun cards) ----------
let root: string | null = null;
const assets = () => {
  if (root) return root;
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    for (const candidate of [path.join(dir, "assets", "sagun-cards"), path.join(dir, "src", "assets", "sagun-cards")])
      if (existsSync(path.join(candidate, "fonts", "NotoSans-Regular.ttf"))) {
        root = candidate;
        return candidate;
      }
    dir = path.dirname(dir);
  }
  throw new Error("CERTIFICATE_ASSETS_MISSING");
};
const cache = new Map<string, Buffer>();
const asset = (name: string) => {
  const file = path.join(assets(), name);
  if (!cache.has(file)) cache.set(file, readFileSync(file));
  return cache.get(file) as Buffer;
};
const FONTS: Record<string, string> = {
  "dev-400": "fonts/NotoSansDevanagari-Regular.ttf",
  "dev-600": "fonts/NotoSansDevanagari-SemiBold.ttf",
  "dev-700": "fonts/NotoSansDevanagari-Bold.ttf",
  "lat-400": "fonts/NotoSans-Regular.ttf",
  "lat-600": "fonts/NotoSans-SemiBold.ttf",
  "lat-700": "fonts/NotoSans-Bold.ttf",
};
type Weight = 400 | 600 | 700;

// Mixed Hindi / English text on one line: each run in its own font, measured to centre or fit.
class Text {
  constructor(private readonly doc: Doc) {
    for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, asset(file));
  }
  private font(dev: boolean, weight: Weight, size: number) {
    return this.doc.font(`${dev ? "dev" : "lat"}-${weight}`).fontSize(size);
  }
  width(value: string, size: number, weight: Weight) {
    return splitRuns(value).reduce((sum, run) => sum + this.font(run.dev, weight, size).widthOfString(run.text), 0);
  }
  // y is the baseline. Shrinks the size to fit maxWidth (down to minSize).
  line(value: string, x: number, y: number, o: { size: number; weight?: Weight; color: string; align?: "left" | "center"; width?: number; minSize?: number }) {
    const weight = o.weight ?? 400;
    let size = o.size;
    if (o.width) while (size > (o.minSize ?? size) && this.width(value, size, weight) > o.width) size -= 0.5;
    const width = this.width(value, size, weight);
    let cursor = o.align === "center" && o.width !== undefined ? x + (o.width - width) / 2 : x;
    this.doc.fillColor(o.color);
    for (const run of splitRuns(value)) {
      this.font(run.dev, weight, size).text(run.text, cursor, y, { lineBreak: false, baseline: "alphabetic" });
      cursor += this.doc.widthOfString(run.text);
    }
    return width;
  }
}

// ---------- ornaments ----------
const goldGradient = (doc: Doc, x0: number, x1: number) => doc.linearGradient(x0, 0, x1, 0).stop(0, C.goldDeep).stop(0.45, C.goldLight).stop(1, C.goldDeep);

function frame(doc: Doc) {
  doc.rect(0, 0, W, H).fill(C.cream);
  // soft inner panel
  doc.roundedRect(22, 22, W - 44, H - 44, 14).fill("#fffdf6");
  doc
    .roundedRect(18, 18, W - 36, H - 36, 16)
    .lineWidth(3)
    .strokeColor(C.gold)
    .stroke();
  doc
    .roundedRect(26, 26, W - 52, H - 52, 12)
    .lineWidth(0.8)
    .strokeColor(C.goldLight)
    .stroke();
  // corner flourishes
  for (const [x, y, sx, sy] of [
    [30, 30, 1, 1],
    [W - 30, 30, -1, 1],
    [30, H - 30, 1, -1],
    [W - 30, H - 30, -1, -1],
  ] as const) {
    doc.save().translate(x, y).scale(sx, sy).lineWidth(1.4).strokeColor(C.gold);
    doc.path("M0 34 C0 14 14 0 34 0").stroke();
    doc.path("M34 0 C44 0 48 8 43 12 C39 15 35 11 37 8").lineWidth(1.1).stroke();
    doc.path("M0 34 C0 44 8 48 12 43 C15 39 11 35 8 37").stroke();
    doc.circle(13, 13, 2.6).fill(C.gold);
    doc.restore();
  }
}

// The blue-and-gold swooshes across the top-left and bottom-right corners.
function ribbons(doc: Doc) {
  doc.save();
  // top-left: behind the corner, clear of the logo
  doc.path("M18 104 C40 62 78 34 132 18 L176 18 C112 34 62 66 18 132 Z").fill(C.navy);
  doc.path("M18 140 C58 74 104 38 190 18 L202 18 C120 42 70 82 18 152 Z").fill(goldGradient(doc, 18, 202));
  // bottom-right
  doc
    .path(
      `M${W - 18} ${H - 104} C${W - 40} ${H - 62} ${W - 78} ${H - 34} ${W - 132} ${H - 18} L${W - 176} ${H - 18} C${W - 112} ${H - 34} ${W - 62} ${H - 66} ${W - 18} ${H - 132} Z`,
    )
    .fill(C.navy);
  doc
    .path(
      `M${W - 18} ${H - 140} C${W - 58} ${H - 74} ${W - 104} ${H - 38} ${W - 190} ${H - 18} L${W - 202} ${H - 18} C${W - 120} ${H - 42} ${W - 70} ${H - 82} ${W - 18} ${H - 152} Z`,
    )
    .fill(goldGradient(doc, W - 202, W - 18));
  doc.restore();
}

function goldRule(doc: Doc, cx: number, y: number, half: number, diamond = true) {
  doc.save().lineWidth(1.2).strokeColor(C.gold);
  doc
    .moveTo(cx - half, y)
    .lineTo(cx - (diamond ? 10 : 0), y)
    .stroke();
  doc
    .moveTo(cx + (diamond ? 10 : 0), y)
    .lineTo(cx + half, y)
    .stroke();
  if (diamond) doc.path(`M${cx - 6} ${y} L${cx} ${y - 5} L${cx + 6} ${y} L${cx} ${y + 5} Z`).fill(C.gold);
  doc.restore();
}

function star(doc: Doc, cx: number, cy: number, r: number, color: string) {
  const points: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const radius = i % 2 === 0 ? r : r * 0.45;
    points.push(`${(cx + radius * Math.cos(angle)).toFixed(2)} ${(cy + radius * Math.sin(angle)).toFixed(2)}`);
  }
  doc.path(`M${points.join(" L")} Z`).fill(color);
}

// The navy "Registration Certificate" banner with folded ends.
function banner(doc: Doc, text: Text, cx: number, y: number, title: string) {
  const w = 400;
  const h = 46;
  const x = cx - w / 2;
  doc.save();
  doc.path(`M${x - 26} ${y + 10} L${x + 6} ${y + 10} L${x + 6} ${y + h + 10} L${x - 26} ${y + h + 10} L${x - 12} ${y + h / 2 + 10} Z`).fill(C.navyDark);
  doc
    .path(`M${x + w + 26} ${y + 10} L${x + w - 6} ${y + 10} L${x + w - 6} ${y + h + 10} L${x + w + 26} ${y + h + 10} L${x + w + 12} ${y + h / 2 + 10} Z`)
    .fill(C.navyDark);
  doc.roundedRect(x, y, w, h, 6).fill(C.navy);
  doc
    .roundedRect(x + 3, y + 3, w - 6, h - 6, 5)
    .lineWidth(1.2)
    .strokeColor(C.goldLight)
    .stroke();
  doc.restore();
  star(doc, x + 26, y + h / 2, 9, C.goldLight);
  star(doc, x + w - 26, y + h / 2, 9, C.goldLight);
  text.line(title, x, y + 31, { size: 23, weight: 700, color: "#ffffff", align: "center", width: w, minSize: 14 });
}

function infoBox(doc: Doc, text: Text, x: number, y: number, label: string, value: string, icon: "calendar" | "person") {
  const w = 210;
  const h = 62;
  doc.roundedRect(x, y, w, h, 12).fill("#fff6dc");
  doc.roundedRect(x, y, w, h, 12).lineWidth(1.4).strokeColor(C.gold).stroke();
  // icon
  doc.save().translate(x + 16, y + 17);
  doc.roundedRect(0, 0, 28, 28, 5).fill(C.navy);
  if (icon === "calendar") {
    doc.rect(4, 9, 20, 15).fill("#ffffff");
    doc.rect(4, 6, 20, 5).fill(C.goldLight);
    for (let r = 0; r < 2; r += 1) for (let c = 0; c < 3; c += 1) doc.rect(6.5 + c * 6, 13 + r * 5, 3.5, 3).fill(C.navy);
  } else {
    doc.circle(14, 10, 5).fill("#ffffff");
    doc.path("M5 24 C5 16 23 16 23 24 Z").fill("#ffffff");
  }
  doc.restore();
  text.line(label, x + 54, y + 25, { size: 11, weight: 600, color: C.ink });
  text.line(value, x + 54, y + 48, { size: 17, weight: 700, color: C.ink, width: w - 62, minSize: 11 });
}

// The gold NPSI seal with blue ribbon tails.
function seal(doc: Doc, text: Text, cx: number, cy: number) {
  doc.save();
  doc.path(`M${cx - 26} ${cy + 22} L${cx - 44} ${cy + 78} L${cx - 30} ${cy + 70} L${cx - 22} ${cy + 84} L${cx - 6} ${cy + 30} Z`).fill(C.navy);
  doc.path(`M${cx + 26} ${cy + 22} L${cx + 44} ${cy + 78} L${cx + 30} ${cy + 70} L${cx + 22} ${cy + 84} L${cx + 6} ${cy + 30} Z`).fill(C.navy);
  const scallop: string[] = [];
  for (let i = 0; i <= 48; i += 1) {
    const angle = (i / 48) * Math.PI * 2;
    const radius = i % 2 === 0 ? 50 : 45;
    scallop.push(`${(cx + radius * Math.cos(angle)).toFixed(2)} ${(cy + radius * Math.sin(angle)).toFixed(2)}`);
  }
  doc.path(`M${scallop.join(" L")} Z`).fill(
    doc
      .radialGradient(cx - 12, cy - 12, 4, cx, cy, 52)
      .stop(0, "#fff1b8")
      .stop(0.6, "#e3b448")
      .stop(1, "#a8741a"),
  );
  doc.circle(cx, cy, 38).lineWidth(1.6).strokeColor("#fff4cf").stroke();
  doc.circle(cx, cy, 33).lineWidth(0.8).strokeColor(C.goldDeep).stroke();
  doc.restore();
  star(doc, cx, cy - 22, 5, C.navy);
  star(doc, cx - 10, cy + 22, 3.5, C.navy);
  star(doc, cx + 10, cy + 22, 3.5, C.navy);
  text.line("NPSI", cx - 40, cy + 8, { size: 20, weight: 700, color: C.navy, align: "center", width: 80 });
}

// A simple palace silhouette at the bottom left (as on the reference design).
function skyline(doc: Doc, x: number, base: number, scale = 0.62) {
  doc.save().translate(x, base).scale(scale).translate(-x, -base).fillColor(C.navy).opacity(0.9);
  const block = (bx: number, w: number, h: number) => doc.rect(x + bx, base - h, w, h).fill();
  const dome = (bx: number, w: number, top: number) => {
    doc.path(`M${x + bx} ${base - top} C${x + bx} ${base - top - w * 0.9} ${x + bx + w} ${base - top - w * 0.9} ${x + bx + w} ${base - top} Z`).fill();
    doc.rect(x + bx + w / 2 - 0.8, base - top - w * 0.9 - 6, 1.6, 7).fill();
  };
  block(0, 160, 18);
  block(10, 20, 40);
  dome(10, 20, 40);
  block(40, 26, 52);
  dome(40, 26, 52);
  block(70, 30, 66);
  dome(70, 30, 66);
  block(104, 26, 52);
  dome(104, 26, 52);
  block(134, 20, 40);
  dome(134, 20, 40);
  doc.fillColor("#fffdf6");
  for (const wx of [16, 46, 54, 76, 86, 110, 118, 140]) doc.rect(x + wx, base - 30, 4, 9).fill();
  doc.path(`M${x + 79} ${base} L${x + 79} ${base - 14} C${x + 79} ${base - 22} ${x + 91} ${base - 22} ${x + 91} ${base - 14} L${x + 91} ${base} Z`).fill();
  doc.restore();
}

const day = (date: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric" }).format(date);

export function drawCertificate(doc: Doc, data: CertificateData) {
  const text = new Text(doc);
  frame(doc);
  ribbons(doc);
  const cx = W / 2;
  doc.image(asset("nps-logo.png"), 46, 34, { width: 128 });
  // Heading and website
  text.line(data.sangathan, 180, 74, { size: 27, weight: 700, color: C.navy, align: "center", width: W - 360, minSize: 18 });
  const site = data.website;
  const siteWidth = text.width(site, 14, 600);
  text.line(site, cx - siteWidth / 2, 98, { size: 14, weight: 600, color: C.navy });
  goldRule(doc, cx - siteWidth / 2 - 70, 93, 56, false);
  goldRule(doc, cx + siteWidth / 2 + 70, 93, 56, false);
  banner(doc, text, cx, 114, data.title || "Registration Certificate");
  goldRule(doc, cx, 186, 70);
  // Certificate text
  text.line(data.certifyLine, 120, 218, { size: 17, weight: 600, color: C.navy, align: "center", width: W - 240, minSize: 12 });
  text.line(data.name, 110, 266, { size: 40, weight: 700, color: C.red, align: "center", width: W - 220, minSize: 20 });
  goldRule(doc, cx, 284, 230);
  text.line(data.bodyLine1, 90, 314, { size: 16, weight: 600, color: C.navy, align: "center", width: W - 180, minSize: 11 });
  text.line(data.bodyLine2, 90, 338, { size: 16, weight: 600, color: C.navy, align: "center", width: W - 180, minSize: 11 });
  // Date, seal, number
  infoBox(doc, text, 80, 366, data.dateLabel || "पंजीकरण दिनांक:", day(data.date), "calendar");
  infoBox(doc, text, W - 80 - 210, 366, data.numberLabel || "पंजीकरण संख्या:", data.number, "person");
  seal(doc, text, cx, 410);
  // Signatory
  const sx = W - 300;
  if (data.signatoryName) text.line(data.signatoryName, sx, 470, { size: 15, weight: 600, color: C.navy, align: "center", width: 210, minSize: 10 });
  doc
    .moveTo(sx, 478)
    .lineTo(sx + 210, 478)
    .lineWidth(1)
    .strokeColor(C.navy)
    .stroke();
  text.line(data.signatoryTitle, sx, 496, { size: 14, weight: 700, color: C.navy, align: "center", width: 210, minSize: 10 });
  text.line(data.sangathan, sx - 20, 513, { size: 11, weight: 600, color: C.navy, align: "center", width: 250, minSize: 8 });
  // Skyline and footer
  skyline(doc, 70, 528);
  const pill = 190;
  doc.roundedRect(cx - pill / 2, 538, pill, 26, 13).fill(C.navy);
  text.line(site, cx - pill / 2, 556, { size: 12, weight: 600, color: "#ffffff", align: "center", width: pill });
  goldRule(doc, cx - pill / 2 - 70, 551, 60, false);
  goldRule(doc, cx + pill / 2 + 70, 551, 60, false);
}

export function certificatePdf(data: CertificateData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: PAGE,
      margin: 0,
      info: { Title: `${data.title || "Registration Certificate"} – ${data.name}`, Author: data.sangathan },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    try {
      drawCertificate(doc, data);
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}
