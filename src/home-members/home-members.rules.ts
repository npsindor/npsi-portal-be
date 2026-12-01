// Who appears on the public home page: the "NPS Family Heads" carousel and today's birthday wishes. Only ACTIVE
// families an administrator switched on (families.show_on_home). Birthdays: every member of those families whose
// birthday is today, of any age (the Sangathan's decision, December 2026), whether the head or a member the family
// added, unless the member was made INACTIVE. Neither list shows a family id, a contact, a birth date or an age.

const isoDay = (value: Date) => value.toISOString().slice(0, 10);

// Whether a birth date falls on `today` (YYYY-MM-DD, India time). 29 February birthdays are wished on 28 February in
// other years.
export const isBirthdayOn = (dob: Date, today: string): boolean => {
  const [, month, day] = isoDay(dob).split("-");
  const [year, todayMonth, todayDay] = today.split("-");
  if (month === todayMonth && day === todayDay) return true;
  const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return month === "02" && day === "29" && todayMonth === "02" && todayDay === "28" && !leap(Number(year));
};

// Whole years between a birth date and `today` (YYYY-MM-DD).
export const ageOn = (dob: Date, today: string): number => {
  const [y, m, d] = isoDay(dob).split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
};

export const isHead = (relationship: string | null | undefined): boolean => ["head", "self", "मुखिया"].includes((relationship || "").trim().toLowerCase());

// Alphabetical by name for the home page lists: case and accents ignored, numbers in natural order; equal names keep
// a stable order by id.
const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
export const byName = <T extends { name: string; id: string }>(a: T, b: T): number =>
  collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
