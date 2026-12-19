/**
 * The 75 Project — Time, Interval & Date-Range Helpers
 * Pure, timezone-safe local date and half-open [start_minute, end_minute) utilities.
 */

export const VALID_WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export type ValidWeekday = (typeof VALID_WEEKDAYS)[number];

const JS_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function isValidIsoDate(dateStr: string): boolean {
  const trimmed = dateStr.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(year, month - 1, day);
  return (
    d.getFullYear() === year &&
    d.getMonth() === month - 1 &&
    d.getDate() === day
  );
}

export function formatLocalIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseLocalIsoDate(dateStr: string): Date {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(year, month - 1, day);
}

export function getNextIsoDate(dateStr: string): string {
  const d = parseLocalIsoDate(dateStr);
  d.setDate(d.getDate() + 1);
  return formatLocalIsoDate(d);
}

export function getPreviousIsoDate(dateStr: string): string {
  const d = parseLocalIsoDate(dateStr);
  d.setDate(d.getDate() - 1);
  return formatLocalIsoDate(d);
}

/**
 * Parses strict 24-hour HH:MM into minutes from local midnight.
 * Allows 24:00 (1440) when allowEndOfDay is true.
 */
export function parseClockTimeToMinutes(
  timeStr: string,
  allowEndOfDay = false
): number | null {
  const trimmed = timeStr.trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (minutes < 0 || minutes > 59) return null;
  if (hours === 24 && minutes === 0 && allowEndOfDay) return 1440;
  if (hours < 0 || hours > 23) return null;
  return hours * 60 + minutes;
}

export function minutesToClockTime(minutes: number): string {
  const clamped = Math.max(0, Math.min(1440, Math.round(minutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatMinutes12Hour(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return '';
  if (minutes === 1440) return '12:00 AM';
  const h24 = Math.floor(minutes / 60);
  const mins = minutes % 60;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 === 0 ? 12 : h24 > 12 ? h24 - 12 : h24;
  return `${h12}:${String(mins).padStart(2, '0')} ${period}`;
}

export function formatMinutesRange(
  startMinute: number | null | undefined,
  endMinute: number | null | undefined
): string {
  if (
    startMinute === null ||
    startMinute === undefined ||
    endMinute === null ||
    endMinute === undefined
  ) {
    return 'Time missing';
  }
  return `${formatMinutes12Hour(startMinute)} – ${formatMinutes12Hour(endMinute)}`;
}

export function validateTimeInterval(
  startMinute: number,
  endMinute: number
): { valid: boolean; error?: string } {
  if (!Number.isInteger(startMinute) || !Number.isInteger(endMinute)) {
    return { valid: false, error: 'Start and end minutes must be whole integers.' };
  }
  if (startMinute < 0 || startMinute >= 1440) {
    return { valid: false, error: 'Start time must be between 00:00 and 23:59.' };
  }
  if (endMinute <= startMinute || endMinute > 1440) {
    return {
      valid: false,
      error: 'End time must be after start time on the same day (overnight intervals are not allowed).',
    };
  }
  return { valid: true };
}

/**
 * Half-open interval overlap check: [startA, endA) vs [startB, endB).
 * Adjacent classes (10:00-12:00 and 12:00-13:00) do NOT overlap.
 */
export function intervalsOverlap(
  startA: number,
  endA: number,
  startB: number,
  endB: number
): boolean {
  return startA < endB && endA > startB;
}

export function overlapMinutes(
  startA: number,
  endA: number,
  startB: number,
  endB: number
): number {
  return Math.max(0, Math.min(endA, endB) - Math.max(startA, startB));
}

/**
 * Checks whether two inclusive date ranges [startA, endA] and [startB, endB]
 * overlap AND contain at least one occurrence of dayOfWeek.
 */
export function dateRangesShareWeekday(
  dayOfWeek: string,
  startA: string | null | undefined,
  endA: string | null | undefined,
  startB: string | null | undefined,
  endB: string | null | undefined
): boolean {
  const effStart =
    startA && startB ? (startA > startB ? startA : startB) : startA || startB || null;
  const effEnd =
    endA && endB ? (endA < endB ? endA : endB) : endA || endB || null;

  if (effStart && effEnd && effStart > effEnd) {
    return false;
  }

  // If either side of the intersection is unbounded, every weekday occurs infinitely often.
  if (!effStart || !effEnd) {
    return true;
  }

  const startDate = parseLocalIsoDate(effStart);
  const endDate = parseLocalIsoDate(effEnd);
  const diffDays = Math.round((endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays >= 6) {
    return true;
  }

  const cursor = new Date(startDate);
  while (cursor <= endDate) {
    if (JS_DAYS[cursor.getDay()] === dayOfWeek) {
      return true;
    }
    cursor.setDate(cursor.getDate() + 1);
  }

  return false;
}

export function normalizeWeekdayName(day: string): ValidWeekday | null {
  const trimmed = day.trim();
  if (!trimmed) return null;
  const normalized = trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase();
  return (VALID_WEEKDAYS as readonly string[]).includes(normalized)
    ? (normalized as ValidWeekday)
    : null;
}

export function normalizeSubjectKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function generateClassId(): string {
  const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return `cls_${cryptoObj.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `cls_${Date.now().toString(36)}_${rand}`;
}
