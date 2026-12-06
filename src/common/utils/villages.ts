import { Transform, type TransformFnParams } from "class-transformer";

// One correct spelling per village (owner, 2026-12-03), so every village list shows each village once. A village
// typed in another way (case, spaces, hyphens, brackets, or a known misspelling) is saved under its official name
// from the community's village list (the same 63 as the frontend's NATIVE_VILLAGES). Other villages are kept as typed.
// Add a misspelling to ALIASES here, then fix saved records with a migration from scripts/village-spellings-sql.mjs.
export const OFFICIAL_VILLAGES: readonly (readonly [string, string])[] = [
  ["Aghawan (Temla)", "अघावन (टेमला)"],
  ["Aghawan-Khedi", "अघावन-खेड़ी"],
  ["Akawlya", "अकावल्या"],
  ["Asangaon", "आसनगांव"],
  ["Bagwa", "बगवा"],
  ["Balwadi", "बलवाड़ी"],
  ["Bangwa", "बंगवा"],
  ["Banihar", "बनिहार"],
  ["Begandi", "बेगन्दी"],
  ["Bejapura", "बेजापुरा"],
  ["Chandawad", "चंदावड़"],
  ["Chhoti Chhalpa", "छोटी छालपा"],
  ["Dabhad (Surpala)", "दाभड (सुरपाला)"],
  ["Dabri", "डाबरी"],
  ["Dalka", "डालका"],
  ["Dasanga", "दसंगा"],
  ["Dasnawal", "दसनावाल"],
  ["Dehri (Deri)", "देहरी (डेरी)"],
  ["Dongargoan", "डोंगरगांव"],
  ["Gandhawad", "गंधावड़"],
  ["Gavsan", "गवसन"],
  ["Gawla", "गवला"],
  ["Ghegawa", "घेगावा"],
  ["Ghotiya", "घोटिया"],
  ["Ghughari", "घुघरी"],
  ["Golwadi", "गोलवाड़ी"],
  ["Gopalpura (Narayanpura)", "गोपालपुरा (नारायणपुरा)"],
  ["Hatola", "हतोला"],
  ["Ichhapur", "इच्छापुर"],
  ["Idaratpur (Badi Chhalpa)", "इदारतपुर (बड़ी छालपा)"],
  ["Jaljyoti", "जलज्योति"],
  ["Kamodwada", "कमोदवाड़ा"],
  ["Keli", "केली"],
  ["Khedi", "खेड़ी"],
  ["Khedi Khanpura", "खेड़ी खानपुरा"],
  ["Likkhi", "लिक्खी"],
  ["Lonara", "लोनारा"],
  ["Maltar", "मलतार"],
  ["Mengoan", "मेनगांव"],
  ["Mothapura", "मोठापुरा"],
  ["Nandgaon-Bagud", "नंदगांव-बगुद"],
  ["Nandgaon-Road", "नंदगांव-रोड"],
  ["Nayanagar", "नयानगर"],
  ["Oon", "ऊन"],
  ["Pandhaniya", "पंधानिया"],
  ["Piprata", "पिपराटा"],
  ["Pipri", "पिपरी"],
  ["Pokhar", "पोखर"],
  ["Rajur", "रजुर"],
  ["Ramangaon", "रमनगांव"],
  ["Rampur (Bamkhal)", "रामपुर (बामखल)"],
  ["Rampura", "रामपुरा"],
  ["Rangaon", "रणगांव"],
  ["Saikheda", "साईखेड़ा"],
  ["Segaon", "सेगांव"],
  ["Singun", "सिनगुण"],
  ["Sinkheda", "सिंखेड़ा"],
  ["Sonipura", "सोनिपुरा"],
  ["Sontalav", "सोनतलाव"],
  ["Surpala", "सुरपाला"],
  ["Temarni", "टेमरनी"],
  ["Temla", "टेमला"],
  ["Ubdi", "उबदी"],
];

const ALIASES: Record<string, string[]> = {
  // Owner, 2026-12-06: the name in brackets is correct, the others are wrong spellings of it.
  Ghegawa: ["Ghegaon", "Ghegoan", "Ghegone", "Ghegava", "Ghegav", "Gheghav", "Ghegaav"],
  Bagwa: ["Baghwa"],
  Gavsan: ["Gaonsan", "Gavson"],
  Dongargoan: ["Dongargaon", "Dongargav"],
  Ghughari: ["Ghughri", "Gughari", "Ghugahri", "Gughri"],
  Mengoan: ["Mengaon", "Mengav"],
  Asangaon: ["Asangav", "Asangao", "Asangoan"],
  Ramangaon: ["Ramangav", "Ramangoan"],
  Ghotiya: ["Ghotya"],
  Likkhi: ["Likhhi", "Likhi"],
  Pipri: ["Pipari"],
  Dasnawal: ["Dasnaval"],
  Temarni: ["Temrani"],
  "Chhoti Chhalpa": ["Chhalpa (Chhoti)"],
  "Gopalpura (Narayanpura)": ["Narayanpura (Gopalpura)"],
  // Correct names confirmed by the owner (2026-12-04) for villages outside the official list.
  Gopalpura: ["Gopalpura"],
  Kamtwada: ["Kamtwada"],
  Pandhana: ["Pandhana"],
};
const HI_ALIASES: Record<string, string[]> = {
  घेगावा: ["घेगांव", "घेगाव", "घेघाव", "घेगॉंव", "घेगोन"],
  गवसन: ["गांवसन", "गावसन"],
  बगवा: ["बघवा"],
};

// "Aghawan (KHEDI)", "aghawan-khedi" and "Aghawan Khedi" share one key.
export const villageSpellingKey = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\-().,_/]+/g, "");

const CORRECT = new Map<string, string>();
for (const [en, hi] of OFFICIAL_VILLAGES) {
  CORRECT.set(villageSpellingKey(en), en);
  CORRECT.set(villageSpellingKey(hi), hi);
}
for (const [en, spellings] of Object.entries(ALIASES)) for (const spelling of spellings) CORRECT.set(villageSpellingKey(spelling), en);
for (const [hi, spellings] of Object.entries(HI_ALIASES)) for (const spelling of spellings) CORRECT.set(villageSpellingKey(spelling), hi);

// Every spelling that is corrected, with its correct name (for migrations and tests).
export const villageCorrections = (): [string, string][] => [...CORRECT.entries()];

export const canonicalVillage = <T>(value: T): T | string => {
  if (typeof value !== "string") return value;
  return CORRECT.get(villageSpellingKey(value)) ?? value;
};

// DTO field decorator: a village (English or Hindi) in its correct spelling.
export const CanonicalVillage = () => Transform(({ value }: TransformFnParams): unknown => canonicalVillage(value));
