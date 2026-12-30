// Travel Help (owner, 2026-12-30): "I need to go to Khargone" — the travel date may be today up to this many days ahead.
export const TRAVEL_MAX_DAYS = 60;
export const TRAVEL_DATE_ERROR = `Travel date must be from today up to ${TRAVEL_MAX_DAYS} days ahead.`;
export const TRAVEL_STATUSES = ["OPEN", "CLOSED", "CANCELLED"] as const;
export const OWNER_STATUSES = ["CLOSED", "CANCELLED"] as const;
export const MAX_OPEN_TRAVEL = 3;
export const SAME_PLACES_ERROR = "From and To can't be the same place.";
export const NOT_FOUND = "Travel request not found.";

export function travelDateValid(value: string, today: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return false;
  const days = (date.getTime() - new Date(`${today}T00:00:00Z`).getTime()) / 86_400_000;
  return days >= 0 && days <= TRAVEL_MAX_DAYS;
}

// "05 Jan 2027" for messages.
export const travelDay = (value: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" }).format(value);
