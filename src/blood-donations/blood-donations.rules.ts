// Blood donation reports and their certificates (owner, 2026-12-30).
export const DONATION_STATUSES = ["PENDING", "CONFIRMED", "REJECTED"] as const;
export const REVIEW_DECISIONS = ["CONFIRMED", "REJECTED"] as const;
export const COURIER_STATUSES = ["NOT_SENT", "PRINTED", "DISPATCHED", "DELIVERED"] as const;
export type CourierStatus = (typeof COURIER_STATUSES)[number];

// A donation can be reported up to this many days after it happened (and never for a future date).
export const REPORT_WITHIN_DAYS = 180;
export const DONATED_ON_ERROR = `Donation date must be today or within the last ${REPORT_WITHIN_DAYS} days.`;
export const DUPLICATE_ERROR = "You have already reported a donation on this date.";
export const NOT_FOUND = "Blood donation not found.";
export const NOT_CONFIRMED = "The certificate is issued once the donation is confirmed.";
export const PINCODE_ERROR = "Enter a valid 6-digit pincode.";
export const REJECT_NEEDS_REMARKS = "Write a reason when rejecting a donation.";

export function donatedOnValid(value: string, today: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return false;
  const days = (new Date(`${today}T00:00:00Z`).getTime() - date.getTime()) / 86_400_000;
  return days >= 0 && days <= REPORT_WITHIN_DAYS;
}

// BDC-<year>-<4-digit serial>: the next number after the year's highest one.
export function nextCertificateNo(year: number, existing: (string | null)[]): string {
  const prefix = `BDC-${year}-`;
  const max = existing.reduce((top, value) => {
    if (!value?.startsWith(prefix)) return top;
    const n = Number(value.slice(prefix.length));
    return Number.isInteger(n) && n > top ? n : top;
  }, 0);
  return `${prefix}${String(max + 1).padStart(4, "0")}`;
}

// Courier steps only move forward from what was recorded, except that the admin may correct to any step; the dates
// are filled the first time a step is reached.
export function courierDates(status: CourierStatus, current: { dispatchedAt: Date | null; deliveredAt: Date | null }, now = new Date()) {
  return {
    dispatchedAt: status === "DISPATCHED" || status === "DELIVERED" ? (current.dispatchedAt ?? now) : null,
    deliveredAt: status === "DELIVERED" ? (current.deliveredAt ?? now) : null,
  };
}

export const BLOOD_CERTIFICATE = {
  title: "Blood Donation Certificate",
  dateLabel: "रक्तदान दिनांक:",
  numberLabel: "प्रमाणपत्र संख्या:",
  certifyLine: "यह प्रमाणित किया जाता है कि श्री / श्रीमती",
  bodyLine2: "मानवता की इस अमूल्य सेवा के लिए संगठन आपका हार्दिक आभार व्यक्त करता है।",
};
// "ने <date> को <place>, <city> में रक्तदान कर एक जीवन बचाने में योगदान दिया।"
export const bloodBodyLine = (place: string, city: string) => `ने ${[place, city].filter(Boolean).join(", ")} में स्वैच्छिक रक्तदान कर जीवन बचाने में अमूल्य योगदान दिया।`;
