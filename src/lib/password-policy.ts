import { z } from "zod";

export const MIN_PASSWORD_LENGTH = 8;
// Batas aman bcrypt (bcrypt memotong input di atas 72 byte)
export const MAX_PASSWORD_LENGTH = 72;

export const newPasswordSchema = z
  .string()
  .min(
    MIN_PASSWORD_LENGTH,
    `Password baru minimal ${MIN_PASSWORD_LENGTH} karakter`
  )
  .max(
    MAX_PASSWORD_LENGTH,
    `Password baru maksimal ${MAX_PASSWORD_LENGTH} karakter`
  );

export function isPasswordLengthValid(pw: string): boolean {
  return pw.length >= MIN_PASSWORD_LENGTH && pw.length <= MAX_PASSWORD_LENGTH;
}
