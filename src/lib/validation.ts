import { z } from "zod";

/** Batas maksimal PostgreSQL INT4 (signed 32-bit integer). */
export const MAX_PG_INT4 = 2_147_483_647;

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Validasi string tanggal `YYYY-MM-DD` (dengan verifikasi kalender asli,
 * menolak `2026-02-30` atau `2026-99-99`) atau ISO-8601 datetime valid.
 */
export function isValidCalendarDateString(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;

  const dateOnly = DATE_ONLY_REGEX.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;
    const d = new Date(Date.UTC(year, month - 1, day));
    return (
      d.getUTCFullYear() === year &&
      d.getUTCMonth() === month - 1 &&
      d.getUTCDate() === day
    );
  }

  // ISO datetime (membutuhkan komponen waktu `T` dan harus parse ke Date valid)
  if (!trimmed.includes("T")) return false;
  const parsed = z.iso.datetime({ offset: true }).safeParse(trimmed);
  if (!parsed.success) {
    const utcParsed = z.iso.datetime().safeParse(trimmed);
    if (!utcParsed.success) return false;
  }
  return !Number.isNaN(Date.parse(trimmed));
}

export const isoDateOrDatetimeSchema = z
  .string()
  .refine(isValidCalendarDateString, "Format atau nilai tanggal tidak valid");

export const optionalIsoDateOrDatetimeSchema = z
  .preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? null : v),
    isoDateOrDatetimeSchema.nullable()
  )
  .optional();

/**
 * Validasi integer non-negatif opsional dengan batas PostgreSQL INT4.
 * Mengubah `""` / spasi kosong menjadi `null` dan menolak boolean (`true`/`false`).
 */
export function optionalNonNegativeInt4Schema(
  negativeMessage = "Nilai tidak boleh negatif"
) {
  return z
    .preprocess((v) => {
      if (v === null || v === undefined) return v;
      if (typeof v === "boolean") return Number.NaN;
      if (typeof v === "string") {
        const trimmed = v.trim();
        return trimmed === "" ? null : Number(trimmed);
      }
      return v;
    }, z.number().int("Nilai harus bilangan bulat").min(0, negativeMessage).max(MAX_PG_INT4, "Nilai melebihi batas maksimum integer").nullable())
    .optional();
}

/**
 * Validasi URL video TikTok: wajib skema http/https dengan hostname `tiktok.com`
 * (menolak `javascript:`, `data:`, shortlink `vm.tiktok.com`, dan domain lain)
 * serta path `/video/<id>`.
 */
export function isValidTikTokVideoUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    const isTikTokHost = host === "tiktok.com" || host.endsWith(".tiktok.com");
    if (!isTikTokHost || host === "vm.tiktok.com") {
      return false;
    }
    return /\/video\/\d+/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

export const tiktokVideoUrlSchema = z
  .string()
  .trim()
  .min(1, "URL video TikTok wajib diisi")
  .refine(
    isValidTikTokVideoUrl,
    "URL harus berupa alamat https://tiktok.com/.../video/<id> yang valid (bukan shortlink vm.tiktok.com)"
  );
