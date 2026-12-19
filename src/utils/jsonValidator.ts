/**
 * The 75 Project — JSON Timetable Validator (v1 + v2)
 * Validates legacy period-number JSON ({ slots: [...] }) and v2 time-based JSON
 * ({ version: 2, days: [...], schedule: [...] }), enforcing declared day status
 * consistency and preserving omitted vs explicit attendance_units.
 */

import {
  isValidIsoDate,
  minutesToClockTime,
  normalizeWeekdayName,
  parseClockTimeToMinutes,
  VALID_WEEKDAYS,
  validateTimeInterval,
  type ValidWeekday,
} from './timeHelpers';

export type DayCoverageStatus = 'classes' | 'free' | 'unreadable' | 'omitted';

export interface RawTimetableSlot {
  day: string;
  period_number: number;
  end_period_number?: number;
  start_time?: string;
  end_time?: string;
  start_minute?: number;
  end_minute?: number;
  attendance_units?: number;
  effective_from?: string;
  effective_to?: string;
  subject_raw: string;
  is_lab: boolean;
}

export interface ValidatedTimetableData {
  version?: 1 | 2;
  slots: RawTimetableSlot[];
  dayCoverage?: Record<ValidWeekday, DayCoverageStatus>;
}

const FREE_PERIOD_PATTERNS = [
  '...',
  '---',
  '-',
  'free',
  'free period',
  'no class',
  'break',
  'lunch',
  '',
];

const UNREADABLE_PATTERNS = ['???', 'unclear', 'illegible', 'unknown', 'tbd'];

export interface ValidationResult {
  valid: boolean;
  data?: ValidatedTimetableData;
  error?: string;
}

function isFreePeriod(subject: string): boolean {
  return FREE_PERIOD_PATTERNS.includes(subject.trim().toLowerCase());
}

function isUnreadableSubject(subject: string): boolean {
  const norm = subject.trim().toLowerCase();
  return UNREADABLE_PATTERNS.includes(norm) || /^\?+$/.test(norm);
}

function buildDefaultCoverage(slots: RawTimetableSlot[]): Record<ValidWeekday, DayCoverageStatus> {
  const coverage = {} as Record<ValidWeekday, DayCoverageStatus>;
  for (const d of VALID_WEEKDAYS) {
    coverage[d] = slots.some((s) => s.day === d) ? 'classes' : 'omitted';
  }
  return coverage;
}

export function validateTimetableJson(jsonString: string): ValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonString.trim());
  } catch {
    return { valid: false, error: 'Invalid JSON. Please check formatting and try again.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, error: 'JSON must be an object with "slots" or v2 "schedule".' };
  }

  const obj = parsed as Record<string, unknown>;

  // Version 2 time-based schema
  if (obj.version === 2 || Array.isArray(obj.schedule)) {
    if (!Array.isArray(obj.schedule)) {
      return { valid: false, error: 'Version 2 JSON must include a "schedule" array.' };
    }

    const dayCoverage = {} as Record<ValidWeekday, DayCoverageStatus>;
    const declaredDays = new Set<ValidWeekday>();
    for (const d of VALID_WEEKDAYS) {
      dayCoverage[d] = 'omitted';
    }

    if (obj.days !== undefined) {
      if (!Array.isArray(obj.days)) {
        return { valid: false, error: '"days" must be an array of { day, status }.' };
      }
      for (let i = 0; i < obj.days.length; i++) {
        const entry = obj.days[i];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          return { valid: false, error: `Day entry ${i + 1}: must be an object.` };
        }
        const dayRec = entry as Record<string, unknown>;
        if (typeof dayRec.day !== 'string') {
          return { valid: false, error: `Day entry ${i + 1}: "day" must be a string.` };
        }
        const normDay = normalizeWeekdayName(dayRec.day);
        if (!normDay) {
          return {
            valid: false,
            error: `Day entry ${i + 1}: "${dayRec.day}" is not valid (use Monday-Saturday).`,
          };
        }
        if (
          dayRec.status !== 'classes' &&
          dayRec.status !== 'free' &&
          dayRec.status !== 'unreadable'
        ) {
          return {
            valid: false,
            error: `Day entry ${i + 1}: "status" must be "classes", "free", or "unreadable".`,
          };
        }
        if (declaredDays.has(normDay)) {
          return {
            valid: false,
            error: `Duplicate day status declaration for ${normDay}.`,
          };
        }
        declaredDays.add(normDay);
        dayCoverage[normDay] = dayRec.status;
      }
    }

    const validatedSlots: RawTimetableSlot[] = [];
    for (let i = 0; i < obj.schedule.length; i++) {
      const rawEntry = obj.schedule[i];
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        return { valid: false, error: `Schedule ${i + 1}: entry must be an object.` };
      }
      const slot = rawEntry as Record<string, unknown>;

      if (typeof slot.day !== 'string') {
        return { valid: false, error: `Schedule ${i + 1}: "day" must be a string.` };
      }
      const normDay = normalizeWeekdayName(slot.day);
      if (!normDay) {
        return {
          valid: false,
          error: `Schedule ${i + 1}: "${slot.day}" is not a valid day (use Monday-Saturday).`,
        };
      }

      if (typeof slot.subject_raw !== 'string' || slot.subject_raw.trim().length === 0) {
        return { valid: false, error: `Schedule ${i + 1}: "subject_raw" cannot be empty.` };
      }
      if (isFreePeriod(slot.subject_raw)) {
        continue;
      }
      if (isUnreadableSubject(slot.subject_raw)) {
        return {
          valid: false,
          error: `Schedule ${i + 1} (${normDay}): "${slot.subject_raw}" is marked illegible/unknown and must be reviewed before importing.`,
        };
      }

      if (typeof slot.start_time !== 'string' || typeof slot.end_time !== 'string') {
        return {
          valid: false,
          error: `Schedule ${i + 1} (${normDay} ${slot.subject_raw}): "start_time" and "end_time" (HH:MM) are required.`,
        };
      }
      const startMin = parseClockTimeToMinutes(slot.start_time, false);
      const endMin = parseClockTimeToMinutes(slot.end_time, true);
      if (startMin === null || endMin === null) {
        return {
          valid: false,
          error: `Schedule ${i + 1} (${normDay} ${slot.subject_raw}): invalid 24h clock time (use HH:MM).`,
        };
      }
      const intervalCheck = validateTimeInterval(startMin, endMin);
      if (!intervalCheck.valid) {
        return {
          valid: false,
          error: `Schedule ${i + 1} (${normDay} ${slot.subject_raw}): ${intervalCheck.error}`,
        };
      }

      let explicitUnits: number | undefined;
      if (slot.attendance_units !== undefined && slot.attendance_units !== null) {
        if (
          typeof slot.attendance_units !== 'number' ||
          !Number.isInteger(slot.attendance_units) ||
          slot.attendance_units < 1
        ) {
          return {
            valid: false,
            error: `Schedule ${i + 1}: "attendance_units" must be a positive whole integer.`,
          };
        }
        explicitUnits = slot.attendance_units;
      }

      let effectiveFrom: string | undefined;
      let effectiveTo: string | undefined;
      if (slot.effective_from !== undefined && slot.effective_from !== null) {
        if (typeof slot.effective_from !== 'string' || !isValidIsoDate(slot.effective_from)) {
          return {
            valid: false,
            error: `Schedule ${i + 1}: "effective_from" must be a valid YYYY-MM-DD date.`,
          };
        }
        effectiveFrom = slot.effective_from.trim();
      }
      if (slot.effective_to !== undefined && slot.effective_to !== null) {
        if (typeof slot.effective_to !== 'string' || !isValidIsoDate(slot.effective_to)) {
          return {
            valid: false,
            error: `Schedule ${i + 1}: "effective_to" must be a valid YYYY-MM-DD date.`,
          };
        }
        effectiveTo = slot.effective_to.trim();
      }
      if (effectiveFrom && effectiveTo && effectiveTo < effectiveFrom) {
        return {
          valid: false,
          error: `Schedule ${i + 1}: "effective_to" cannot be before "effective_from".`,
        };
      }

      const periodNum =
        typeof slot.period_number === 'number' &&
        Number.isInteger(slot.period_number) &&
        slot.period_number >= 1
          ? slot.period_number
          : 0;

      const isLab =
        slot.is_lab === true || slot.subject_raw.toLowerCase().includes('lab');

      if (!declaredDays.has(normDay) && dayCoverage[normDay] === 'omitted') {
        dayCoverage[normDay] = 'classes';
      }

      validatedSlots.push({
        day: normDay,
        period_number: periodNum,
        start_time: minutesToClockTime(startMin),
        end_time: minutesToClockTime(endMin),
        start_minute: startMin,
        end_minute: endMin,
        ...(explicitUnits !== undefined ? { attendance_units: explicitUnits } : {}),
        ...(effectiveFrom ? { effective_from: effectiveFrom } : {}),
        ...(effectiveTo ? { effective_to: effectiveTo } : {}),
        subject_raw: slot.subject_raw.trim(),
        is_lab: isLab,
      });
    }

    // Enforce declared day status vs extracted schedule entries consistency
    for (const d of VALID_WEEKDAYS) {
      const count = validatedSlots.filter((s) => s.day === d).length;
      if (dayCoverage[d] === 'classes' && count === 0) {
        return {
          valid: false,
          error: `${d} is declared as "classes" in "days", but has 0 extracted classes in "schedule".`,
        };
      }
      if (dayCoverage[d] === 'free' && count > 0) {
        return {
          valid: false,
          error: `${d} is declared as "free" in "days", but contains ${count} class(es) in "schedule".`,
        };
      }
    }

    const hasConfirmedFreeDays = Object.values(dayCoverage).some((st) => st === 'free');
    if (validatedSlots.length === 0 && !hasConfirmedFreeDays) {
      return { valid: false, error: 'No classes or confirmed free days found in JSON.' };
    }

    return {
      valid: true,
      data: {
        version: 2,
        slots: validatedSlots,
        dayCoverage,
      },
    };
  }

  // Legacy v1 period-number schema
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

    const normalizedDay = normalizeWeekdayName(slot.day);
    if (!normalizedDay) {
      return {
        valid: false,
        error: `Slot ${i + 1}: "${slot.day}" is not a valid day. Use Monday-Saturday.`,
      };
    }

    if (
      typeof slot.period_number !== 'number' ||
      !Number.isInteger(slot.period_number) ||
      slot.period_number < 1
    ) {
      return {
        valid: false,
        error: `Slot ${i + 1}: "period_number" must be a positive whole number.`,
      };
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
    }

    if (typeof slot.subject_raw !== 'string') {
      return { valid: false, error: `Slot ${i + 1}: "subject_raw" must be a string.` };
    }

    if (isFreePeriod(slot.subject_raw)) {
      continue;
    }

    if (isUnreadableSubject(slot.subject_raw)) {
      return {
        valid: false,
        error: `Slot ${i + 1} (${normalizedDay}): "${slot.subject_raw}" is illegible and requires review.`,
      };
    }

    let explicitUnits: number | undefined;
    if (slot.attendance_units !== undefined && slot.attendance_units !== null) {
      if (
        typeof slot.attendance_units !== 'number' ||
        !Number.isInteger(slot.attendance_units) ||
        slot.attendance_units < 1
      ) {
        return {
          valid: false,
          error: `Slot ${i + 1}: "attendance_units" must be a positive whole integer.`,
        };
      }
      explicitUnits = slot.attendance_units;
    }

    let startMinute: number | undefined;
    let endMinute: number | undefined;
    if (typeof slot.start_time === 'string' && typeof slot.end_time === 'string') {
      const s = parseClockTimeToMinutes(slot.start_time, false);
      const e = parseClockTimeToMinutes(slot.end_time, true);
      if (s === null || e === null || !validateTimeInterval(s, e).valid) {
        return {
          valid: false,
          error: `Slot ${i + 1}: invalid clock time range.`,
        };
      }
      startMinute = s;
      endMinute = e;
    }

    const isLab =
      slot.is_lab === true || slot.subject_raw.toLowerCase().includes('lab');

    validatedSlots.push({
      day: normalizedDay,
      period_number: slot.period_number,
      ...(endPeriodNumber !== undefined ? { end_period_number: endPeriodNumber } : {}),
      ...(startMinute !== undefined ? { start_minute: startMinute, start_time: minutesToClockTime(startMinute) } : {}),
      ...(endMinute !== undefined ? { end_minute: endMinute, end_time: minutesToClockTime(endMinute) } : {}),
      ...(explicitUnits !== undefined ? { attendance_units: explicitUnits } : {}),
      subject_raw: slot.subject_raw.trim(),
      is_lab: isLab,
    });
  }

  if (validatedSlots.length === 0) {
    return { valid: false, error: 'No actual classes found — all slots were free periods.' };
  }

  return {
    valid: true,
    data: {
      version: 1,
      slots: validatedSlots,
      dayCoverage: buildDefaultCoverage(validatedSlots),
    },
  };
}

export function extractUniqueSubjects(
  data: ValidatedTimetableData
): { name: string; isLab: boolean }[] {
  const subjectMap = new Map<string, boolean>();
  for (const slot of data.slots) {
    const existing = subjectMap.get(slot.subject_raw);
    subjectMap.set(slot.subject_raw, existing || slot.is_lab);
  }
  return Array.from(subjectMap.entries())
    .map(([name, isLab]) => ({ name, isLab }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
