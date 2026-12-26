/**
 * Tracking IDs are short enough to guess (ORD- plus six digits), so a tracking
 * ID alone never shows an order. The visitor must also give the phone number
 * that was used for that order.
 */

/** Last 10 digits, so "+91 98765 43210" equals "9876543210". Empty if too short. */
export function normalizePhone(phone: unknown): string {
  const digits = String(phone ?? '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}

export function phoneMatches(given: unknown, ...onOrder: unknown[]): boolean {
  const wanted = normalizePhone(given);
  return wanted !== '' && onOrder.some((phone) => normalizePhone(phone) === wanted);
}

/** Case-insensitive exact match, with special characters treated as plain text. */
export function exactMatch(text: string): RegExp {
  return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
}
