/**
 * The 75 Project — JSON Timetable Validator
 * Validates JSON output from LLM timetable extraction or backend parser
 * Handles free periods (---), lab detection (is_lab), and multi-period spans
 */

export interface RawTimetableSlot {
  day: string;
  period_number: number;
  end_period_number?: number;
  subject_raw: string;
  is_lab: boolean;
  start_time?: string | null;
  end_time?: string | null;
  room?: string | null;
}

export interface ValidatedTimetableData {
  slots: RawTimetableSlot[];
}

const VALID_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Patterns that indicate a free period / no class
const FREE_PERIOD_PATTERNS = ['...', '---', '-', 'free', 'free period', 'no class', 'break', 'lunch', ''];

export interface ValidationResult {
  valid: boolean;
  data?: ValidatedTimetableData;
  error?: string;
}

function isFreePeriod(subject: string): boolean {
  const normalized = subject.trim().toLowerCase();
  return FREE_PERIOD_PATTERNS.includes(normalized);
}

export function validateTimetableJson(jsonString: string): ValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonString.trim());
  } catch {
    return { valid: false, error: 'Invalid JSON. Please check formatting and try again.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, error: 'JSON must be an object with a "slots" array.' };
  }

  const obj = parsed as Record<string, unknown>;

  if (!Array.isArray(obj.slots)) {
    return { valid: false, error: 'Missing "slots" array in the JSON.' };
  }

  if (obj.slots.length === 0) {
    return { valid: false, error: 'The "slots" array is empty. No classes found.' };
  }

  const validatedSlots: RawTimetableSlot[] = [];

  for (let i = 0; i < obj.slots.length; i++) {
    const rawEntry = obj.slots[i];
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      return { valid: false, error: `Slot ${i + 1}: entry must be an object.` };
    }
    const slot = rawEntry as Record<string, unknown>;

    if (typeof slot.day !== 'string') {
      return { valid: false, error: `Slot ${i + 1}: "day" must be a string.` };
    }

    const trimmedDay = slot.day.trim();
    const normalizedDay = trimmedDay.charAt(0).toUpperCase() + trimmedDay.slice(1).toLowerCase();
    if (!VALID_DAYS.includes(normalizedDay)) {
      return { valid: false, error: `Slot ${i + 1}: "${slot.day}" is not a valid day. Use Monday-Saturday.` };
    }

    if (
      typeof slot.period_number !== 'number' ||
      !Number.isInteger(slot.period_number) ||
      slot.period_number < 1
    ) {
      return { valid: false, error: `Slot ${i + 1}: "period_number" must be a positive whole number.` };
    }

    let endPeriodNumber: number | undefined;
    if (slot.end_period_number !== undefined && slot.end_period_number !== null) {
      if (
        typeof slot.end_period_number !== 'number' ||
        !Number.isInteger(slot.end_period_number) ||
        slot.end_period_number < slot.period_number
      ) {
        return {
          valid: false,
          error: `Slot ${i + 1}: "end_period_number" must be a whole number >= period_number.`,
        };
      }
      if (slot.end_period_number > slot.period_number) {
        endPeriodNumber = slot.end_period_number;
      }
    } else if (slot.period_span !== undefined && slot.period_span !== null) {
      if (
        typeof slot.period_span !== 'number' ||
        !Number.isInteger(slot.period_span) ||
        slot.period_span < 1
      ) {
        return {
          valid: false,
          error: `Slot ${i + 1}: "period_span" must be a positive whole number.`,
        };
      }
      if (slot.period_span > 1) {
        endPeriodNumber = slot.period_number + slot.period_span - 1;
      }
    }

    if (typeof slot.subject_raw !== 'string') {
      return { valid: false, error: `Slot ${i + 1}: "subject_raw" must be a string.` };
    }

    if (isFreePeriod(slot.subject_raw)) {
      continue;
    }

    const isLab =
      slot.is_lab === true || slot.subject_raw.toLowerCase().includes('lab');

    validatedSlots.push({
      day: normalizedDay,
      period_number: slot.period_number,
      ...(endPeriodNumber !== undefined ? { end_period_number: endPeriodNumber } : {}),
      subject_raw: slot.subject_raw.trim(),
      is_lab: isLab,
      ...(typeof slot.start_time === 'string' && slot.start_time.trim()
        ? { start_time: slot.start_time.trim() }
        : {}),
      ...(typeof slot.end_time === 'string' && slot.end_time.trim()
        ? { end_time: slot.end_time.trim() }
        : {}),
      ...(typeof slot.room === 'string' && slot.room.trim()
        ? { room: slot.room.trim() }
        : {}),
    });
  }

  if (validatedSlots.length === 0) {
    return { valid: false, error: 'No actual classes found — all slots were free periods.' };
  }

  return {
    valid: true,
    data: { slots: validatedSlots },
  };
}

/**
 * Extract unique subject names from validated timetable data
 */
export function extractUniqueSubjects(data: ValidatedTimetableData): { name: string; isLab: boolean }[] {
  const subjectMap = new Map<string, boolean>();
  for (const slot of data.slots) {
    const existing = subjectMap.get(slot.subject_raw);
    subjectMap.set(slot.subject_raw, existing || slot.is_lab);
  }
  return Array.from(subjectMap.entries())
    .map(([name, isLab]) => ({ name, isLab }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
