// Masking of personal contact details for everyone who is not the super admin (sub-admins working in Admin → Families,
// Registrations, Student registrations or Registration payments). They still see names, villages, ids, statuses and
// relationships to do their work, but never another family's full mobile number, email, address or date of birth.
// Standard partial masking: enough to recognise a record ("98******10", "ra****@gmail.com"), not to contact or
// identify the person outside the portal. A marriage anniversary is masked like a date of birth.

const PHONE_KEYS =
  /^(mobile|phone|contactNumber|alternateMobile|alternatePhone|whatsapp|whatsappNumber|guardianMobile|guardianPhone|mobileDigits|contactDigits|contactPhone|payerMobile)$/i;
const EMAIL_KEYS = /^(email|guardianEmail|payerEmail|actorEmail)$/i;
const ADDRESS_KEYS = /^(address|localAddress|permanentAddress|currentAddress|fullAddress|streetAddress)$/i;
const DOB_KEYS = /^(dob|dateOfBirth|birthDate|anniversaryDate)$/i;

export const MASK = "*";

export const maskPhone = (value: string): string => {
  const digits = value.replace(/\D/g, "");
  if (digits.length < 4) return MASK.repeat(Math.max(digits.length, 4));
  const last10 = digits.slice(-10);
  return `${last10.slice(0, 2)}${MASK.repeat(Math.max(last10.length - 4, 2))}${last10.slice(-2)}`;
};

export const maskEmail = (value: string): string => {
  const at = value.lastIndexOf("@");
  if (at < 1) return MASK.repeat(6);
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  return `${local.slice(0, Math.min(2, local.length - 1) || 1)}${MASK.repeat(4)}@${domain}`;
};

// Only the area / city part after the last comma stays readable ("12 MG Road, Vijay Nagar" → "****, Vijay Nagar").
export const maskAddress = (value: string): string => {
  const parts = value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 1 ? `${MASK.repeat(4)}, ${parts.at(-1)}` : MASK.repeat(4);
};

// The year stays (age group), day and month are hidden: "1989-12-02" → "1989-**-**".
export const maskDob = (value: string): string => {
  const year = /^(\d{4})/.exec(value)?.[1];
  return year ? `${year}-${MASK.repeat(2)}-${MASK.repeat(2)}` : `${MASK.repeat(4)}-${MASK.repeat(2)}-${MASK.repeat(2)}`;
};

const maskValue = (key: string, value: unknown): unknown => {
  if (value === null || value === undefined || value === "") return value;
  if (value instanceof Date && DOB_KEYS.test(key)) return maskDob(value.toISOString());
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const text = String(value);
  if (PHONE_KEYS.test(key)) return maskPhone(text);
  if (EMAIL_KEYS.test(key)) return maskEmail(text);
  if (ADDRESS_KEYS.test(key)) return maskAddress(text);
  if (DOB_KEYS.test(key)) return maskDob(text);
  return undefined;
};

// A copy of any response (object, array, nested members lists, JSON strings of members) with the personal fields
// masked. Dates and other values are kept as they are.
export const maskPersonal = <T>(input: T): T => {
  const walk = (value: unknown, key = ""): unknown => {
    if (Array.isArray(value)) return value.map((item) => walk(item));
    if (value instanceof Date) {
      const masked = maskValue(key, value);
      return masked === undefined ? value : masked;
    }
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, walk(v, k)]));
    }
    // A members list stored as JSON text (older application rows).
    if (typeof value === "string" && /^membersData$/i.test(key) && /^\s*[[{]/.test(value)) {
      try {
        return JSON.stringify(walk(JSON.parse(value)));
      } catch {
        return value;
      }
    }
    const masked = maskValue(key, value);
    return masked === undefined ? value : masked;
  };
  return walk(input) as T;
};

// For a route open to the super admin and to sub-admins: the full response for the super admin, masked for anyone else.
export const forViewer = <T>(superAdmin: boolean, value: T): T => (superAdmin ? value : maskPersonal(value));
