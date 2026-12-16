/**
 * The 75 Project — Date Helper Utilities
 */

const DAYS_OF_WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * Returns the day name for a Date object (e.g., "Monday")
 */
export function getDayOfWeek(date: Date): string {
  return DAYS_OF_WEEK[date.getDay()];
}

/**
 * Formats a Date to YYYY-MM-DD string for DB storage
 */
export function formatDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Parse a YYYY-MM-DD string back to a Date in local midnight
 */
export function parseDate(dateStr: string): Date {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(year, month - 1, day);
}

/**
 * Returns the YYYY-MM-DD string immediately preceding the given YYYY-MM-DD date string.
 */
export function getPreviousDateStr(dateStr: string): string {
  const date = parseDate(dateStr);
  date.setDate(date.getDate() - 1);
  return formatDate(date);
}

/**
 * Returns the inclusive upper date bound min(today, semesterEnd) or today when semesterEnd is empty.
 */
export function getEffectiveEndDateStr(
  semesterEnd?: string | null,
  todayStr: string = formatDate(new Date())
): string {
  const trimmedEnd = semesterEnd?.trim();
  if (!trimmedEnd) return todayStr;
  return trimmedEnd < todayStr ? trimmedEnd : todayStr;
}

/**
 * Returns the count of each weekday between start and end (inclusive)
 * Result: { Monday: 5, Tuesday: 4, ... }
 * Optionally excludes dates that fall within provided ranges.
 */
export function getWeekdaysBetween(
  start: Date,
  end: Date,
  excludeRanges: { start: Date; end: Date }[] = []
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const day of WEEKDAY_NAMES) {
    counts[day] = 0;
  }

  const current = new Date(start);
  current.setHours(0, 0, 0, 0);
  const endDate = new Date(end);
  endDate.setHours(0, 0, 0, 0);

  // Normalize exclude ranges
  const normalizedExcludes = excludeRanges.map(r => {
    const s = new Date(r.start);
    s.setHours(0, 0, 0, 0);
    const e = new Date(r.end);
    e.setHours(0, 0, 0, 0);
    return { start: s, end: e };
  });

  while (current <= endDate) {
    const isExcluded = normalizedExcludes.some(
      r => current >= r.start && current <= r.end
    );

    if (!isExcluded) {
      const dayName = getDayOfWeek(current);
      if (dayName !== 'Sunday') {
        counts[dayName] = (counts[dayName] || 0) + 1;
      }
    }
    current.setDate(current.getDate() + 1);
  }

  return counts;
}

/**
 * Format a date for display (e.g., "Tue, Jul 22")
 */
export function formatDateDisplay(date: Date): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${days[date.getDay()]}, ${months[date.getMonth()]} ${date.getDate()}`;
}

/**
 * Parses a strict 24-hour HH:MM string into minutes since midnight, returning null if invalid.
 */
export function parseTimeToMinutes(timeStr: string): number | null {
  const trimmed = timeStr.trim();
  const match = /^(\d{2}):(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export interface PeriodTimingValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Validates period timing intervals for completeness, 24-hour range, non-reversed bounds,
 * and non-overlapping schedules.
 */
export function validatePeriodTimings(
  periods: Array<{ period_num: number; start_time: string; end_time: string }>
): PeriodTimingValidationResult {
  if (periods.length === 0) {
    return { valid: false, error: 'Add at least one period before continuing.' };
  }

  const parsed: Array<{ period_num: number; start: number; end: number }> = [];
  for (const p of periods) {
    const start = parseTimeToMinutes(p.start_time);
    if (start === null) {
      return {
        valid: false,
        error: `Period ${p.period_num}: enter a valid 24-hour start time (HH:MM).`,
      };
    }
    const end = parseTimeToMinutes(p.end_time);
    if (end === null) {
      return {
        valid: false,
        error: `Period ${p.period_num}: enter a valid 24-hour end time (HH:MM).`,
      };
    }
    if (end <= start) {
      return {
        valid: false,
        error: `Period ${p.period_num}: end time must be after start time.`,
      };
    }
    parsed.push({ period_num: p.period_num, start, end });
  }

  const sorted = [...parsed].sort((a, b) => a.start - b.start || a.period_num - b.period_num);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (curr.start < prev.end) {
      return {
        valid: false,
        error: `Period ${prev.period_num} and Period ${curr.period_num} overlap in time.`,
      };
    }
  }

  return { valid: true };
}

/**
 * Format time like "9:00 AM"
 */
export function formatTime(timeStr: string): string {
  if (!timeStr) return '';
  const [hours, minutes] = timeStr.split(':').map(Number);
  const period = hours >= 12 ? 'PM' : 'AM';
  const displayHours = hours === 0 ? 12 : hours > 12 ? hours - 12 : hours;
  return `${displayHours}:${String(minutes).padStart(2, '0')} ${period}`;
}

/**
 * Check if a date is today
 */
export function isToday(date: Date): boolean {
  const today = new Date();
  return (
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  );
}

/**
 * Get an array of dates from semester start up to min(today, semesterEnd).
 */
export function getDatesFromStart(
  startDateStr: string,
  endDateStr?: string | null,
  todayStr: string = formatDate(new Date())
): Date[] {
  const dates: Date[] = [];
  if (!startDateStr) return dates;

  const effectiveEndStr = getEffectiveEndDateStr(endDateStr, todayStr);
  const start = parseDate(startDateStr);
  const end = parseDate(effectiveEndStr);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) return dates;

  start.setHours(0, 0, 0, 0);
  end.setHours(0, 0, 0, 0);
  if (start > end) return dates;

  const current = new Date(start);
  while (current <= end) {
    dates.push(new Date(current));
    current.setDate(current.getDate() + 1);
  }

  return dates;
}
