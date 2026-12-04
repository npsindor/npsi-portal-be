import { Transform, type TransformFnParams } from "class-transformer";

// One correct spelling per village (owner, 2026-12-03), so every village list shows each village once. A village
// typed in another way (case, spaces, hyphens, brackets, or a known misspelling) is saved under its official name
// from the community's village list (the same 62 as the frontend's NATIVE_VILLAGES). Other villages are kept as typed.
// Add a misspelling to ALIASES here and to a migration for the records already saved.
export const OFFICIAL_VILLAGES: readonly (readonly [string, string])[] = [
  ["Aghawan (Temla)", "अघावन (टेमला)"],
  ["Aghawan-Khedi", "अघावन-खेड़ी"],
  ["Akawlya", "अकावल्या"],
  ["Asangaon", "आसनगांव"],
  ["Idaratpur (Badi Chhalpa)", "इदारतपुर (बड़ी छालपा)"],
  ["Ichhapur", "इच्छापुर"],
  ["Oon", "ऊन"],
  ["Ubdi", "उबदी"],
  ["Kamodwada", "कमोदवाड़ा"],
  ["Keli", "केली"],
  ["Khedi", "खेड़ी"],
  ["Khedi Khanpura", "खेड़ी खानपुरा"],
  ["Ghughri", "घुघरी"],
  ["Ghotiya", "घोटिया"],
  ["Ghegaon", "घेगांव"],
  ["Gandhawad", "गंधावड़"],
  ["Gawla", "गवला"],
  ["Gaonsan", "गांवसन"],
  ["Golwadi", "गोलवाड़ी"],
  ["Gopalpura (Narayanpura)", "गोपालपुरा (नारायणपुरा)"],
  ["Chandawad", "चंदावड़"],
  ["Chhoti Chhalpa", "छोटी छालपा"],
  ["Jaljyoti", "जलज्योति"],
  ["Temla", "टेमला"],
  ["Temarni", "टेमरनी"],
  ["Dabri", "डाबरी"],
  ["Dabhad (Surpala)", "दाभड (सुरपाला)"],
  ["Dalka", "डालका"],
  ["Dongargaon", "डोंगरगांव"],
  ["Dasanga", "दसंगा"],
  ["Dasnawal", "दसनावाल"],
  ["Dehri (Deri)", "देहरी (डेरी)"],
  ["Nandgaon-Bagud", "नंदगांव-बगुद"],
  ["Nandgaon-Road", "नंदगांव-रोड"],
  ["Nayanagar", "नयानगर"],
  ["Pandhaniya", "पंधानिया"],
  ["Pipri", "पिपरी"],
  ["Piprata", "पिपराटा"],
  ["Pokhar", "पोखर"],
  ["Bangwa", "बंगवा"],
  ["Banihar", "बनिहार"],
  ["Balwadi", "बलवाड़ी"],
  ["Bejapura", "बेजापुरा"],
  ["Begandi", "बेगन्दी"],
  ["Maltar", "मलतार"],
  ["Mengaon", "मेनगांव"],
  ["Mothapura", "मोठापुरा"],
  ["Rajur", "रजुर"],
  ["Rangaon", "रणगांव"],
  ["Ramangaon", "रमनगांव"],
  ["Rampura", "रामपुरा"],
  ["Rampur (Bamkhal)", "रामपुर (बामखल)"],
  ["Likkhi", "लिक्खी"],
  ["Lonara", "लोनारा"],
  ["Singun", "सिनगुण"],
  ["Sinkheda", "सिंखेड़ा"],
  ["Saikheda", "साईखेड़ा"],
  ["Sontalav", "सोनतलाव"],
  ["Sonipura", "सोनिपुरा"],
  ["Surpala", "सुरपाला"],
  ["Segaon", "सेगांव"],
  ["Hatola", "हतोला"],
];

const ALIASES: Record<string, string[]> = {
  Ghegaon: ["Ghegoan", "Ghegone", "Ghegava", "Ghegav", "Gheghav", "Ghegawa", "Ghegaav"],
  Asangaon: ["Asangav", "Asangao", "Asangoan"],
  Ramangaon: ["Ramangav", "Ramangoan"],
  Dongargaon: ["Dongargoan", "Dongargav"],
  Ghotiya: ["Ghotya"],
  Ghughri: ["Ghughari", "Gughari", "Ghugahri", "Gughri"],
  Likkhi: ["Likhhi", "Likhi"],
  Pipri: ["Pipari"],
  Dasnawal: ["Dasnaval"],
  Mengaon: ["Mengoan", "Mengav"],
  Temarni: ["Temrani"],
  "Chhoti Chhalpa": ["Chhalpa (Chhoti)"],
  "Gopalpura (Narayanpura)": ["Narayanpura (Gopalpura)"],
  // Correct names confirmed by the owner (2026-12-04) for villages outside the official list.
  Baghwa: ["Bagwa", "Baghwa"],
  Gavsan: ["Gavson", "Gavsan"],
  Gopalpura: ["Gopalpura"],
  Kamtwada: ["Kamtwada"],
  Pandhana: ["Pandhana"],
};
const HI_ALIASES: Record<string, string[]> = {
  घेगांव: ["घेगाव", "घेगावा", "घेघाव", "घेगॉंव", "घेगोन"],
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
