/**
 * The 75 Project — Database Query Functions (v2.1 / Schema v6)
 * All CRUD operations using expo-sqlite async API with stable class_id meetings,
 * half-open time-interval conflict checks, weekday-scoped period templates, and 4 edit scopes.
 */

import type { SQLiteDatabase } from 'expo-sqlite';
import type { ValidatedTimetableData } from '@/utils/jsonValidator';
import { formatDate, getDayOfWeek, getPreviousDateStr } from '@/utils/dateHelpers';
import {
  dateRangesShareWeekday,
  generateClassId,
  getNextIsoDate,
  intervalsOverlap,
  minutesToClockTime,
  normalizeSubjectKey,
  parseClockTimeToMinutes,
  parseLocalIsoDate,
  validateTimeInterval,
} from '@/utils/timeHelpers';
import {
  clampScopeToRevision,
  doesRevisionOverlapRange,
  intersectRevisionWithScope,
  splitRevisionForEditRange,
  type ScheduleRevision,
  type ScheduleScopeSpec,
} from '@/services/scheduleEngine';
import type { ReconcileMarksMode } from '@/services/timetableImport';
import type { ShiftAllPlan } from '@/services/conflictResolver';
import { selectEligibleSlotsForDay } from './slotEligibility';

// ============================================================
// Types
// ============================================================

export interface UserPreferences {
  id: number;
  calculation_mode: 'aggregate' | 'per_subject';
  semester_start: string;
  semester_end: string;
  exam_start: string | null;
  exam_end: string | null;
  onboarding_complete: number;
}

export interface PeriodTiming {
  id: number;
  day_of_week?: string | null;
  period_num: number;
  start_time: string;
  end_time: string;
  start_minute?: number | null;
  end_minute?: number | null;
}

export interface Subject {
  id: number;
  name: string;
  type: 'theory' | 'lab';
  manual_held_offset: number;
  manual_attended_offset: number;
}

export interface SubjectAlias {
  id: number;
  alias_normalized: string;
  subject_id: number;
  created_at: string;
}

export interface TimetableSlot {
  id: number;
  class_id?: string;
  day_of_week: string;
  period_num: number;
  end_period_num: number | null;
  start_minute?: number | null;
  end_minute?: number | null;
  subject_id: number;
  effective_from: string | null;
  effective_to: string | null;
  attendance_units?: number;
  needs_resolution?: number;
  created_at?: string;
  updated_at?: string;
}

export type SlotConflictResolution = 'fail' | 'replace_prospective' | 'replace_retrospective';

export interface TimetableConflict {
  day: string;
  periodNum: number;
  endPeriodNum: number | null;
  startMinute?: number | null;
  endMinute?: number | null;
  existingSlotId: number;
  existingClassId?: string;
  existingPeriodNum: number;
  existingEndPeriodNum: number | null;
  existingStartMinute?: number | null;
  existingEndMinute?: number | null;
  existingSubjectId: number;
  existingSubjectName: string;
  incomingSubjectName: string;
}

export interface ImportTimetableResult {
  importedSubjects: number;
  addedSlots: number;
  skippedDuplicates: number;
  replacedSlots: number;
  conflicts: TimetableConflict[];
}

export class SlotConflictError extends Error {
  constructor(
    public readonly day: string,
    public readonly periodNum: number,
    public readonly existingSubjectName: string,
    public readonly endPeriodNum: number | null = null
  ) {
    const label =
      endPeriodNum && endPeriodNum > periodNum
        ? `Periods ${periodNum}-${endPeriodNum}`
        : `Period ${periodNum}`;
    super(`${day} ${label} overlaps with existing slot (${existingSubjectName}).`);
    this.name = 'SlotConflictError';
  }
}

export function doPeriodRangesOverlap(
  startA: number,
  endA: number | null | undefined,
  startB: number,
  endB: number | null | undefined
): boolean {
  const resolvedEndA = endA != null && endA > startA ? endA : startA;
  const resolvedEndB = endB != null && endB > startB ? endB : startB;
  return startA <= resolvedEndB && startB <= resolvedEndA;
}

export interface TimetableSlotWithSubject extends TimetableSlot {
  subject_name: string;
  subject_type: 'theory' | 'lab' | string;
  start_time?: string;
  end_time?: string;
}

export interface DailyException {
  id: number;
  date: string;
  period_num: number;
  class_id?: string | null;
  subject_id: number;
  start_minute?: number | null;
  end_minute?: number | null;
  units?: number;
  status: 'absent' | 'cancelled';
}

export interface ExamPeriod {
  id: number;
  name: string;
  start_date: string;
  end_date: string;
}

export type ManualAdjustmentActionType =
  | 'add_held_attended'
  | 'add_held_absent'
  | 'remove_held_attended'
  | 'remove_held_absent'
  | 'add_attended'
  | 'remove_attended';

export interface ManualAdjustment {
  id: number;
  subject_id: number;
  date: string;
  held_delta: number;
  attended_delta: number;
  action_type: ManualAdjustmentActionType;
  note: string | null;
}

export interface AddManualAdjustmentInput {
  subjectId: number;
  date: string;
  heldDelta: number;
  attendedDelta: number;
  actionType: ManualAdjustmentActionType;
  note?: string | null;
}

// ============================================================
// User Preferences
// ============================================================

export async function getPreferences(db: SQLiteDatabase): Promise<UserPreferences> {
  const row = await db.getFirstAsync<UserPreferences>(
    'SELECT * FROM UserPreferences WHERE id = 1;'
  );
  if (!row) {
    return {
      id: 1,
      calculation_mode: 'aggregate',
      semester_start: '',
      semester_end: '',
      exam_start: null,
      exam_end: null,
      onboarding_complete: 0,
    };
  }
  return row;
}

export async function setCalculationMode(
  db: SQLiteDatabase,
  mode: 'aggregate' | 'per_subject'
): Promise<void> {
  await db.runAsync(
    'UPDATE UserPreferences SET calculation_mode = ? WHERE id = 1;',
    [mode]
  );
}

export async function setSemesterStart(db: SQLiteDatabase, date: string): Promise<void> {
  await db.runAsync('UPDATE UserPreferences SET semester_start = ? WHERE id = 1;', [date]);
}

export async function setSemesterEnd(db: SQLiteDatabase, date: string): Promise<void> {
  await db.runAsync('UPDATE UserPreferences SET semester_end = ? WHERE id = 1;', [date]);
}

export async function setExamDates(
  db: SQLiteDatabase,
  start: string | null,
  end: string | null
): Promise<void> {
  await db.runAsync(
    'UPDATE UserPreferences SET exam_start = ?, exam_end = ? WHERE id = 1;',
    [start, end]
  );
}

export async function setOnboardingComplete(db: SQLiteDatabase): Promise<void> {
  await db.runAsync('UPDATE UserPreferences SET onboarding_complete = 1 WHERE id = 1;');
}

// ============================================================
// Period Timings (Default & Per-Weekday Templates)
// ============================================================

export async function getAllPeriodTimings(
  db: SQLiteDatabase,
  dayOfWeek?: string | null
): Promise<PeriodTiming[]> {
  if (dayOfWeek) {
    const dayRows = await db.getAllAsync<PeriodTiming>(
      'SELECT * FROM PeriodTimings WHERE day_of_week = ? ORDER BY period_num ASC;',
      [dayOfWeek]
    );
    if (dayRows.length > 0) return dayRows;
  }
  return db.getAllAsync<PeriodTiming>(
    'SELECT * FROM PeriodTimings WHERE day_of_week IS NULL ORDER BY period_num ASC;'
  );
}

export async function getAllPeriodTimingTemplates(db: SQLiteDatabase): Promise<PeriodTiming[]> {
  return db.getAllAsync<PeriodTiming>(
    "SELECT * FROM PeriodTimings ORDER BY COALESCE(day_of_week, ''), period_num ASC;"
  );
}

export async function setPeriodTiming(
  db: SQLiteDatabase,
  periodNum: number,
  startTime: string,
  endTime: string,
  dayOfWeek: string | null = null
): Promise<void> {
  const startMin = parseClockTimeToMinutes(startTime, false);
  const endMin = parseClockTimeToMinutes(endTime, true);
  await db.runAsync(
    `INSERT INTO PeriodTimings (day_of_week, period_num, start_time, end_time, start_minute, end_minute)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(COALESCE(day_of_week, ''), period_num) DO UPDATE SET
       start_time = excluded.start_time,
       end_time = excluded.end_time,
       start_minute = excluded.start_minute,
       end_minute = excluded.end_minute;`,
    [dayOfWeek, periodNum, startTime, endTime, startMin, endMin]
  );
}

export async function bulkInsertPeriodTimings(
  db: SQLiteDatabase,
  timings: { period_num: number; start_time: string; end_time: string }[],
  dayOfWeek: string | null = null
): Promise<void> {
  await db.withTransactionAsync(async () => {
    if (dayOfWeek === null) {
      await db.runAsync('DELETE FROM PeriodTimings WHERE day_of_week IS NULL;');
    } else {
      await db.runAsync('DELETE FROM PeriodTimings WHERE day_of_week = ?;', [dayOfWeek]);
    }
    for (const t of timings) {
      await setPeriodTiming(db, t.period_num, t.start_time, t.end_time, dayOfWeek);
    }
  });
}

export async function countSlotsReferencingPeriod(
  db: SQLiteDatabase,
  periodNum: number,
  dayOfWeek: string | null = null
): Promise<number> {
  if (dayOfWeek) {
    const row = await db.getFirstAsync<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM TimetableSlots
       WHERE day_of_week = ? AND effective_to IS NULL
         AND period_num <= ? AND COALESCE(end_period_num, period_num) >= ?;`,
      [dayOfWeek, periodNum, periodNum]
    );
    return row?.cnt ?? 0;
  }
  const row = await db.getFirstAsync<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM TimetableSlots
     WHERE effective_to IS NULL
       AND period_num <= ? AND COALESCE(end_period_num, period_num) >= ?;`,
    [periodNum, periodNum]
  );
  return row?.cnt ?? 0;
}

export async function copyPeriodTimingsToDays(
  db: SQLiteDatabase,
  timings: { period_num: number; start_time: string; end_time: string }[],
  targetDays: string[]
): Promise<void> {
  await db.withTransactionAsync(async () => {
    for (const day of targetDays) {
      await db.runAsync('DELETE FROM PeriodTimings WHERE day_of_week = ?;', [day]);
      for (const t of timings) {
        await setPeriodTiming(db, t.period_num, t.start_time, t.end_time, day);
      }
    }
  });
}

export async function savePeriodTimingsTemplate(
  db: SQLiteDatabase,
  timings: { period_num: number; start_time: string; end_time: string }[],
  dayOfWeek: string | null = null,
  options?: {
    applyToExistingClasses?: boolean;
    effectiveFrom?: string | null;
    effectiveTo?: string | null;
  }
): Promise<{ updatedClasses: number }> {
  let updatedClasses = 0;

  await db.withTransactionAsync(async () => {
    if (dayOfWeek === null) {
      await db.runAsync('DELETE FROM PeriodTimings WHERE day_of_week IS NULL;');
    } else {
      await db.runAsync('DELETE FROM PeriodTimings WHERE day_of_week = ?;', [dayOfWeek]);
    }
    for (const t of timings) {
      await setPeriodTiming(db, t.period_num, t.start_time, t.end_time, dayOfWeek);
    }

    if (options?.applyToExistingClasses) {
      const timingMap = new Map<number, { startMin: number; endMin: number }>();
      for (const t of timings) {
        const s = parseClockTimeToMinutes(t.start_time, false);
        const e = parseClockTimeToMinutes(t.end_time, true);
        if (s !== null && e !== null && validateTimeInterval(s, e).valid) {
          timingMap.set(t.period_num, { startMin: s, endMin: e });
        }
      }

      const slots = dayOfWeek
        ? await db.getAllAsync<TimetableSlot>(
            'SELECT * FROM TimetableSlots WHERE day_of_week = ? AND period_num > 0;',
            [dayOfWeek]
          )
        : await db.getAllAsync<TimetableSlot>(
            'SELECT * FROM TimetableSlots WHERE period_num > 0;'
          );

      const editFrom = options.effectiveFrom ?? null;
      const editTo = options.effectiveTo ?? null;
      const nowIso = new Date().toISOString();

      const changed = new Set<number>();
      for (const slot of slots) {
        if (!doesRevisionOverlapRange(slot, editFrom, editTo)) continue;
        const startT = timingMap.get(slot.period_num);
        const endT = timingMap.get(slot.end_period_num ?? slot.period_num);
        if (!startT || !endT || endT.endMin <= startT.startMin) continue;

        if (editFrom === null && editTo === null) {
          await db.runAsync(
            `UPDATE TimetableSlots
             SET start_minute = ?, end_minute = ?, needs_resolution = 0, updated_at = ?
             WHERE id = ?;`,
            [startT.startMin, endT.endMin, nowIso, slot.id]
          );
          changed.add(slot.id);
        } else {
          const resolvedUnits = slot.attendance_units ?? 1;
          const newId = await replaceSlotInScope(db, slot, {
            subjectId: slot.subject_id,
            dayOfWeek: slot.day_of_week,
            periodNum: slot.period_num,
            endPeriodNum: slot.end_period_num,
            startMinute: startT.startMin,
            endMinute: endT.endMin,
            attendanceUnits: resolvedUnits > 0 ? resolvedUnits : 1,
            effectiveFrom: slot.effective_from && (!editFrom || slot.effective_from > editFrom) ? slot.effective_from : editFrom,
            effectiveTo: slot.effective_to && (!editTo || slot.effective_to < editTo) ? slot.effective_to : editTo,
            preserveClassId: true,
          });
          changed.add(newId);
        }
      }
      // Check the final schedule, including custom classes that have no template.
      // Throw inside the transaction so both template and class edits roll back.
      updatedClasses = changed.size;
      if (changed.size) {
        const rows = await db.getAllAsync<TimetableSlot>('SELECT * FROM TimetableSlots;');
        for (const row of rows) {
          if (!changed.has(row.id)) continue;
          if (rows.some(other => other.id !== row.id && doSlotEntriesOverlapInTimeOrPeriod(row, other))) {
            throw new Error(`Classes overlap on ${row.day_of_week}. Adjust the timings and try again. No changes saved.`);
          }
        }
      }
    }
  });

  return { updatedClasses };
}

// ============================================================
// Subjects & Aliases
// ============================================================

export async function getAllSubjects(db: SQLiteDatabase): Promise<Subject[]> {
  return db.getAllAsync<Subject>('SELECT * FROM Subjects ORDER BY name ASC;');
}

export async function addSubject(
  db: SQLiteDatabase,
  name: string,
  type: 'theory' | 'lab' = 'theory'
): Promise<number> {
  const result = await db.runAsync(
    'INSERT INTO Subjects (name, type) VALUES (?, ?);',
    [name.trim(), type]
  );
  return result.lastInsertRowId;
}

export async function renameSubject(
  db: SQLiteDatabase,
  id: number,
  newName: string
): Promise<void> {
  await db.runAsync('UPDATE Subjects SET name = ? WHERE id = ?;', [newName.trim(), id]);
}

export async function deleteSubject(db: SQLiteDatabase, id: number): Promise<void> {
  await db.runAsync('DELETE FROM Subjects WHERE id = ?;', [id]);
}

export async function updateSubjectOffsets(
  db: SQLiteDatabase,
  id: number,
  heldOffset: number,
  attendedOffset: number
): Promise<void> {
  await db.runAsync(
    'UPDATE Subjects SET manual_held_offset = ?, manual_attended_offset = ? WHERE id = ?;',
    [heldOffset, attendedOffset, id]
  );
}

export async function getSubjectAliases(db: SQLiteDatabase): Promise<SubjectAlias[]> {
  return db.getAllAsync<SubjectAlias>('SELECT * FROM SubjectAliases ORDER BY id ASC;');
}

export async function saveSubjectAlias(
  db: SQLiteDatabase,
  aliasRaw: string,
  subjectId: number
): Promise<void> {
  const normalized = normalizeSubjectKey(aliasRaw);
  if (!normalized) return;
  const nowIso = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO SubjectAliases (alias_normalized, subject_id, created_at)
     VALUES (?, ?, ?)
     ON CONFLICT(alias_normalized) DO UPDATE SET subject_id = excluded.subject_id;`,
    [normalized, subjectId, nowIso]
  );
}

// ============================================================
// Dated Manual Adjustments
// ============================================================

export async function getManualAdjustments(
  db: SQLiteDatabase,
  subjectId?: number
): Promise<ManualAdjustment[]> {
  if (subjectId !== undefined) {
    return db.getAllAsync<ManualAdjustment>(
      'SELECT * FROM ManualAdjustments WHERE subject_id = ? ORDER BY date DESC, id DESC;',
      [subjectId]
    );
  }
  return db.getAllAsync<ManualAdjustment>(
    'SELECT * FROM ManualAdjustments ORDER BY date DESC, id DESC;'
  );
}

export async function addManualAdjustment(
  db: SQLiteDatabase,
  input: AddManualAdjustmentInput
): Promise<number> {
  const trimmedNote = input.note?.trim() || null;
  const result = await db.runAsync(
    `INSERT INTO ManualAdjustments (subject_id, date, held_delta, attended_delta, action_type, note)
     VALUES (?, ?, ?, ?, ?, ?);`,
    [
      input.subjectId,
      input.date,
      input.heldDelta,
      input.attendedDelta,
      input.actionType,
      trimmedNote,
    ]
  );
  return result.lastInsertRowId;
}

export async function deleteManualAdjustment(
  db: SQLiteDatabase,
  adjustmentId: number
): Promise<void> {
  await db.runAsync('DELETE FROM ManualAdjustments WHERE id = ?;', [adjustmentId]);
}

// ============================================================
// Timetable Slots & Revision Management
// ============================================================

const SLOT_WITH_SUBJECT_SELECT = `
  SELECT ts.*, s.name as subject_name, s.type as subject_type,
         COALESCE(pt_day_start.start_time, pt_def_start.start_time) as template_start_time,
         COALESCE(pt_day_end.end_time, pt_def_end.end_time) as template_end_time
  FROM TimetableSlots ts
  JOIN Subjects s ON ts.subject_id = s.id
  LEFT JOIN PeriodTimings pt_day_start
    ON pt_day_start.day_of_week = ts.day_of_week AND pt_day_start.period_num = ts.period_num
  LEFT JOIN PeriodTimings pt_def_start
    ON pt_def_start.day_of_week IS NULL AND pt_def_start.period_num = ts.period_num
  LEFT JOIN PeriodTimings pt_day_end
    ON pt_day_end.day_of_week = ts.day_of_week AND pt_day_end.period_num = COALESCE(ts.end_period_num, ts.period_num)
  LEFT JOIN PeriodTimings pt_def_end
    ON pt_def_end.day_of_week IS NULL AND pt_def_end.period_num = COALESCE(ts.end_period_num, ts.period_num)
`;

function mapSlotWithSubjectRow(
  row: TimetableSlotWithSubject & { template_start_time?: string; template_end_time?: string }
): TimetableSlotWithSubject {
  const startTime =
    row.start_minute !== null && row.start_minute !== undefined
      ? minutesToClockTime(row.start_minute)
      : row.template_start_time;
  const endTime =
    row.end_minute !== null && row.end_minute !== undefined
      ? minutesToClockTime(row.end_minute)
      : row.template_end_time;

  return {
    id: row.id,
    class_id: row.class_id || `legacy_${row.id}`,
    day_of_week: row.day_of_week,
    period_num: row.period_num,
    end_period_num: row.end_period_num ?? null,
    start_minute: row.start_minute ?? null,
    end_minute: row.end_minute ?? null,
    subject_id: row.subject_id,
    effective_from: row.effective_from ?? null,
    effective_to: row.effective_to ?? null,
    attendance_units: (row.attendance_units ?? 1) > 0 ? (row.attendance_units ?? 1) : 1,
    needs_resolution: row.needs_resolution ?? 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
    subject_name: row.subject_name,
    subject_type: row.subject_type,
    start_time: startTime,
    end_time: endTime,
  };
}

async function resolveSlotMinutesFromTemplates(
  db: SQLiteDatabase,
  dayOfWeek: string,
  periodNum: number,
  endPeriodNum: number | null,
  explicitStart?: number | null,
  explicitEnd?: number | null
): Promise<{ startMinute: number | null; endMinute: number | null }> {
  if (
    explicitStart !== null &&
    explicitStart !== undefined &&
    explicitEnd !== null &&
    explicitEnd !== undefined
  ) {
    return { startMinute: explicitStart, endMinute: explicitEnd };
  }

  if (periodNum <= 0) {
    return { startMinute: explicitStart ?? null, endMinute: explicitEnd ?? null };
  }

  const timings = await getAllPeriodTimings(db, dayOfWeek);
  const byNum = new Map(timings.map((t) => [t.period_num, t]));
  const startT = byNum.get(periodNum);
  const endT = byNum.get(endPeriodNum && endPeriodNum > periodNum ? endPeriodNum : periodNum);

  const startMin =
    explicitStart ??
    startT?.start_minute ??
    (startT ? parseClockTimeToMinutes(startT.start_time, false) : null);
  const endMin =
    explicitEnd ??
    endT?.end_minute ??
    (endT ? parseClockTimeToMinutes(endT.end_time, true) : null);

  return { startMinute: startMin, endMinute: endMin };
}

function doSlotEntriesOverlapInTimeOrPeriod(
  a: Pick<TimetableSlot, 'day_of_week' | 'period_num' | 'end_period_num' | 'start_minute' | 'end_minute' | 'effective_from' | 'effective_to'>,
  b: Pick<TimetableSlot, 'day_of_week' | 'period_num' | 'end_period_num' | 'start_minute' | 'end_minute' | 'effective_from' | 'effective_to'>
): boolean {
  if (a.day_of_week !== b.day_of_week) return false;
  if (!dateRangesShareWeekday(a.day_of_week, a.effective_from, a.effective_to, b.effective_from, b.effective_to)) {
    return false;
  }

  const aHasTime = a.start_minute != null && a.end_minute != null && a.end_minute > a.start_minute;
  const bHasTime = b.start_minute != null && b.end_minute != null && b.end_minute > b.start_minute;
  if (aHasTime && bHasTime) {
    return intervalsOverlap(a.start_minute!, a.end_minute!, b.start_minute!, b.end_minute!);
  }

  if (a.period_num > 0 && b.period_num > 0) {
    return doPeriodRangesOverlap(a.period_num, a.end_period_num, b.period_num, b.end_period_num);
  }

  return false;
}

export async function getAllSlots(db: SQLiteDatabase): Promise<TimetableSlotWithSubject[]> {
  const rows = await db.getAllAsync<any>(
    `${SLOT_WITH_SUBJECT_SELECT}
     ORDER BY ts.day_of_week, COALESCE(ts.start_minute, 9999), ts.period_num, ts.id;`
  );
  return rows.map(mapSlotWithSubjectRow);
}

export async function getActiveSlots(db: SQLiteDatabase): Promise<TimetableSlotWithSubject[]> {
  const rows = await db.getAllAsync<any>(
    `${SLOT_WITH_SUBJECT_SELECT}
     WHERE ts.effective_to IS NULL
     ORDER BY ts.day_of_week, COALESCE(ts.start_minute, 9999), ts.period_num, ts.id;`
  );
  return rows.map(mapSlotWithSubjectRow);
}

export async function getSlotsForDay(
  db: SQLiteDatabase,
  dayOfWeek: string,
  dateStr?: string
): Promise<TimetableSlotWithSubject[]> {
  if (dateStr) {
    const rows = await db.getAllAsync<any>(
      `${SLOT_WITH_SUBJECT_SELECT}
       WHERE ts.day_of_week = ?
         AND (ts.effective_from IS NULL OR ts.effective_from <= ?)
         AND (ts.effective_to IS NULL OR ts.effective_to >= ?)
       ORDER BY COALESCE(ts.start_minute, 9999), ts.period_num, ts.id;`,
      [dayOfWeek, dateStr, dateStr]
    );
    return selectEligibleSlotsForDay(rows.map(mapSlotWithSubjectRow), dateStr);
  }

  const rows = await db.getAllAsync<any>(
    `${SLOT_WITH_SUBJECT_SELECT}
     WHERE ts.day_of_week = ?
       AND ts.effective_to IS NULL
     ORDER BY COALESCE(ts.start_minute, 9999), ts.period_num, ts.id;`,
    [dayOfWeek]
  );
  return selectEligibleSlotsForDay(rows.map(mapSlotWithSubjectRow));
}

async function closeOrDeleteSlotForProspectiveChange(
  db: SQLiteDatabase,
  slotId: number,
  effectiveDate: string
): Promise<void> {
  const existing = await db.getFirstAsync<TimetableSlot>(
    'SELECT * FROM TimetableSlots WHERE id = ?;',
    [slotId]
  );
  if (!existing) return;

  if (existing.effective_from && existing.effective_from >= effectiveDate) {
    await db.runAsync('DELETE FROM TimetableSlots WHERE id = ?;', [slotId]);
    return;
  }

  const prevDate = getPreviousDateStr(effectiveDate);
  const nowIso = new Date().toISOString();
  await db.runAsync(
    'UPDATE TimetableSlots SET effective_to = ?, updated_at = ? WHERE id = ?;',
    [prevDate, nowIso, slotId]
  );
}

// Several revisions can share a class ID. Only the replaced slice loses its marks.
async function deleteRevisionMarks(db: SQLiteDatabase, row: TimetableSlot) {
  if (!row.class_id) return;
  await db.runAsync(
    `DELETE FROM DailyExceptions WHERE class_id = ? AND subject_id = ?
       AND date BETWEEN COALESCE(?, '0001-01-01') AND COALESCE(?, '9999-12-31');`,
    [row.class_id, row.subject_id, row.effective_from ?? null, row.effective_to ?? null]
  );
}

async function cutoutSlotForEditRange(
  db: SQLiteDatabase,
  existing: TimetableSlot,
  editFrom: string | null,
  editTo: string | null
): Promise<void> {
  const split = splitRevisionForEditRange(
    { effective_from: existing.effective_from, effective_to: existing.effective_to },
    editFrom,
    editTo
  );
  const nowIso = new Date().toISOString();

  if (!split.before && !split.after) {
    await db.runAsync('DELETE FROM TimetableSlots WHERE id = ?;', [existing.id]);
    return;
  }

  if (split.before && !split.after) {
    await db.runAsync(
      'UPDATE TimetableSlots SET effective_from = ?, effective_to = ?, updated_at = ? WHERE id = ?;',
      [split.before.effective_from, split.before.effective_to, nowIso, existing.id]
    );
    return;
  }

  if (!split.before && split.after) {
    await db.runAsync(
      'UPDATE TimetableSlots SET effective_from = ?, effective_to = ?, updated_at = ? WHERE id = ?;',
      [split.after.effective_from, split.after.effective_to, nowIso, existing.id]
    );
    return;
  }

  // Both before and after exist (temporary custom range edit): keep before on existing row, insert after with same class_id
  await db.runAsync(
    'UPDATE TimetableSlots SET effective_from = ?, effective_to = ?, updated_at = ? WHERE id = ?;',
    [split.before!.effective_from, split.before!.effective_to, nowIso, existing.id]
  );
  await db.runAsync(
    `INSERT INTO TimetableSlots (
       class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
       subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    [
      existing.class_id || generateClassId(),
      existing.day_of_week,
      existing.period_num,
      existing.end_period_num ?? null,
      existing.start_minute ?? null,
      existing.end_minute ?? null,
      existing.subject_id,
      split.after!.effective_from,
      split.after!.effective_to,
      (existing.attendance_units ?? 1) > 0 ? (existing.attendance_units ?? 1) : 1,
      existing.needs_resolution ?? 0,
      existing.created_at || nowIso,
      nowIso,
    ]
  );
}

async function replaceSlotInScope(
  db: SQLiteDatabase,
  existing: TimetableSlot,
  nextValues: {
    subjectId: number;
    dayOfWeek: string;
    periodNum: number;
    endPeriodNum: number | null;
    startMinute: number | null;
    endMinute: number | null;
    attendanceUnits: number;
    effectiveFrom: string | null;
    effectiveTo: string | null;
    preserveClassId: boolean;
  }
): Promise<number> {
  await cutoutSlotForEditRange(db, existing, nextValues.effectiveFrom, nextValues.effectiveTo);
  const nowIso = new Date().toISOString();
  const classId = nextValues.preserveClassId
    ? existing.class_id || generateClassId()
    : generateClassId();

  const res = await db.runAsync(
    `INSERT INTO TimetableSlots (
       class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
       subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?);`,
    [
      classId,
      nextValues.dayOfWeek,
      nextValues.periodNum,
      nextValues.endPeriodNum,
      nextValues.startMinute,
      nextValues.endMinute,
      nextValues.subjectId,
      nextValues.effectiveFrom,
      nextValues.effectiveTo,
      nextValues.attendanceUnits,
      nowIso,
      nowIso,
    ]
  );
  return res.lastInsertRowId;
}

function resolveTargetEffectiveFrom(
  effectiveFrom: string | null,
  onConflict: SlotConflictResolution
): string | null {
  if (onConflict === 'replace_retrospective') return null;
  if (onConflict === 'replace_prospective') return effectiveFrom ?? formatDate(new Date());
  return effectiveFrom;
}

function doesEffectiveStartCover(
  existingEffectiveFrom: string | null | undefined,
  targetEffectiveFrom: string | null
): boolean {
  if (targetEffectiveFrom === null) {
    return existingEffectiveFrom == null;
  }
  if (existingEffectiveFrom == null) {
    return true;
  }
  return existingEffectiveFrom <= targetEffectiveFrom;
}

async function deleteOverlappingSlotsForWholeSemester(
  db: SQLiteDatabase,
  dayOfWeek: string,
  target: Pick<TimetableSlot, 'day_of_week' | 'period_num' | 'end_period_num' | 'start_minute' | 'end_minute'>,
  excludeSlotId?: number
): Promise<number> {
  const sameDaySlots = await db.getAllAsync<TimetableSlot>(
    'SELECT * FROM TimetableSlots WHERE day_of_week = ?;',
    [dayOfWeek]
  );

  let deletedCount = 0;
  for (const row of sameDaySlots) {
    if (excludeSlotId !== undefined && row.id === excludeSlotId) continue;
    if (
      doSlotEntriesOverlapInTimeOrPeriod(
        { ...target, effective_from: null, effective_to: null },
        { ...row, effective_from: null, effective_to: null }
      )
    ) {
      await db.runAsync('DELETE FROM TimetableSlots WHERE id = ?;', [row.id]);
      deletedCount++;
    }
  }
  return deletedCount;
}

export async function refreshNeedsResolutionForDay(
  db: SQLiteDatabase,
  dayOfWeek: string
): Promise<void> {
  const [active, existingTemplates] = await Promise.all([
    db.getAllAsync<TimetableSlot>(
      'SELECT * FROM TimetableSlots WHERE day_of_week = ? AND effective_to IS NULL ORDER BY id ASC;',
      [dayOfWeek]
    ),
    getAllPeriodTimingTemplates(db),
  ]);

  const hasTimingTemplate = (row: TimetableSlot) =>
    existingTemplates.some(
      (t) =>
        t.period_num === row.period_num &&
        (t.day_of_week === row.day_of_week || t.day_of_week == null)
    );

  const overlappingIds = new Set<number>();
  for (let i = 0; i < active.length; i++) {
    const row = active[i];
    const hasStart = row.start_minute !== null && row.start_minute !== undefined;
    const hasEnd = row.end_minute !== null && row.end_minute !== undefined;

    if (hasStart !== hasEnd || (hasStart && hasEnd && row.end_minute! <= row.start_minute!)) {
      overlappingIds.add(row.id);
    } else if (!hasStart && !hasEnd) {
      const covered = hasTimingTemplate(row);
      if (
        (existingTemplates.length > 0 && row.period_num > 0 && !covered) ||
        ((row.needs_resolution ?? 0) === 1 && !covered)
      ) {
        overlappingIds.add(row.id);
      }
    }
    for (let j = i + 1; j < active.length; j++) {
      if (doSlotEntriesOverlapInTimeOrPeriod(active[i], active[j])) {
        overlappingIds.add(active[i].id);
        overlappingIds.add(active[j].id);
      }
    }
  }

  for (const row of active) {
    const nextFlag = overlappingIds.has(row.id) ? 1 : 0;
    if ((row.needs_resolution ?? 0) !== nextFlag) {
      await db.runAsync('UPDATE TimetableSlots SET needs_resolution = ? WHERE id = ?;', [
        nextFlag,
        row.id,
      ]);
    }
  }
}

export async function addSlot(
  db: SQLiteDatabase,
  dayOfWeek: string,
  periodNum: number,
  subjectId: number,
  options?: {
    effectiveFrom?: string | null;
    effectiveTo?: string | null;
    endPeriodNum?: number | null;
    startMinute?: number | null;
    endMinute?: number | null;
    attendanceUnits?: number;
    classId?: string;
    requireConfiguredTimings?: boolean;
    onConflict?: SlotConflictResolution;
  }
): Promise<number> {
  const effectiveFrom = options?.effectiveFrom ?? null;
  const effectiveTo = options?.effectiveTo ?? null;
  const endPeriodNum =
    options?.endPeriodNum != null && options.endPeriodNum > periodNum
      ? options.endPeriodNum
      : null;
  const onConflict = options?.onConflict ?? 'fail';
  const attendanceUnits =
    options?.attendanceUnits && options.attendanceUnits > 0
      ? Math.round(options.attendanceUnits)
      : 1;
  const targetEffectiveFrom = resolveTargetEffectiveFrom(effectiveFrom, onConflict);

  const hasExplicitTimes =
    options?.startMinute !== null &&
    options?.startMinute !== undefined &&
    options?.endMinute !== null &&
    options?.endMinute !== undefined;

  const { startMinute, endMinute } = await resolveSlotMinutesFromTemplates(
    db,
    dayOfWeek,
    periodNum,
    endPeriodNum,
    options?.startMinute,
    options?.endMinute
  );

  if (periodNum > 0 && !hasExplicitTimes && (startMinute === null || endMinute === null)) {
    const existingTemplates = await getAllPeriodTimingTemplates(db);
    if (existingTemplates.length > 0 || options?.requireConfiguredTimings) {
      throw new Error(
        `Period ${periodNum} is not configured in Period Timings for ${dayOfWeek}. Add Period ${periodNum} timings or enter clock times manually.`
      );
    }
  }

  if (startMinute !== null && endMinute !== null) {
    const intervalCheck = validateTimeInterval(startMinute, endMinute);
    if (!intervalCheck.valid) {
      throw new Error(intervalCheck.error);
    }
  }

  const candidateShape = {
    day_of_week: dayOfWeek,
    period_num: periodNum,
    end_period_num: endPeriodNum,
    start_minute: startMinute,
    end_minute: endMinute,
    effective_from: targetEffectiveFrom,
    effective_to: effectiveTo,
  };

  const allOnDay = await db.getAllAsync<any>(
    `${SLOT_WITH_SUBJECT_SELECT}
     WHERE ts.day_of_week = ?
     ORDER BY ts.id ASC;`,
    [dayOfWeek]
  );
  const mappedOnDay: TimetableSlotWithSubject[] = allOnDay.map(mapSlotWithSubjectRow);

  const activeOnDay = mappedOnDay.filter((row) => row.effective_to === null);
  const overlappingInScope = mappedOnDay.filter((row) =>
    doSlotEntriesOverlapInTimeOrPeriod(candidateShape, row)
  );
  const overlappingActive = activeOnDay.filter((row) =>
    doSlotEntriesOverlapInTimeOrPeriod(candidateShape, row)
  );
  const overlappingClosed =
    targetEffectiveFrom === null
      ? mappedOnDay.filter(
          (row) =>
            row.effective_to !== null &&
            doSlotEntriesOverlapInTimeOrPeriod(
              { ...candidateShape, effective_from: null, effective_to: null },
              { ...row, effective_from: null, effective_to: null }
            )
        )
      : [];

  const isExactSameSlot =
    overlappingInScope.length === 1 &&
    overlappingInScope[0].subject_id === subjectId &&
    (overlappingInScope[0].needs_resolution ?? 0) === 0 &&
    overlappingInScope[0].start_minute === startMinute &&
    overlappingInScope[0].end_minute === endMinute &&
    (overlappingInScope[0].effective_to ?? null) === effectiveTo &&
    doesEffectiveStartCover(overlappingInScope[0].effective_from, targetEffectiveFrom) &&
    overlappingClosed.length === 0;

  if (isExactSameSlot) {
    return overlappingInScope[0].id;
  }

  if (
    onConflict === 'fail' &&
    (overlappingInScope.length > 0 || (targetEffectiveFrom === null && overlappingClosed.length > 0))
  ) {
    const overlappingRows = [...overlappingInScope, ...overlappingClosed];
    const names = Array.from(new Set(overlappingRows.map((s) => s.subject_name))).join(', ');
    throw new SlotConflictError(dayOfWeek, periodNum, names, endPeriodNum);
  }

  let newSlotId = 0;
  const nowIso = new Date().toISOString();
  const classId = options?.classId || generateClassId();

  await db.withTransactionAsync(async () => {
    if (onConflict === 'replace_prospective') {
      const changeDate = effectiveFrom ?? formatDate(new Date());
      for (const existing of overlappingInScope) {
        if (effectiveTo !== null) {
          await cutoutSlotForEditRange(db, existing, changeDate, effectiveTo);
        } else {
          await closeOrDeleteSlotForProspectiveChange(db, existing.id, changeDate);
        }
      }
      await refreshNeedsResolutionForDay(db, dayOfWeek);
      const result = await db.runAsync(
        `INSERT INTO TimetableSlots (
           class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
           subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?);`,
        [
          classId,
          dayOfWeek,
          periodNum,
          endPeriodNum,
          startMinute,
          endMinute,
          subjectId,
          changeDate,
          effectiveTo,
          attendanceUnits,
          nowIso,
          nowIso,
        ]
      );
      newSlotId = result.lastInsertRowId;
    } else if (onConflict === 'replace_retrospective') {
      await deleteOverlappingSlotsForWholeSemester(db, dayOfWeek, candidateShape);
      await refreshNeedsResolutionForDay(db, dayOfWeek);
      const result = await db.runAsync(
        `INSERT INTO TimetableSlots (
           class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
           subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 0, ?, ?);`,
        [
          classId,
          dayOfWeek,
          periodNum,
          endPeriodNum,
          startMinute,
          endMinute,
          subjectId,
          attendanceUnits,
          nowIso,
          nowIso,
        ]
      );
      newSlotId = result.lastInsertRowId;
    } else {
      const result = await db.runAsync(
        `INSERT INTO TimetableSlots (
           class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
           subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?);`,
        [
          classId,
          dayOfWeek,
          periodNum,
          endPeriodNum,
          startMinute,
          endMinute,
          subjectId,
          effectiveFrom,
          effectiveTo,
          attendanceUnits,
          nowIso,
          nowIso,
        ]
      );
      newSlotId = result.lastInsertRowId;
    }
  });

  return newSlotId;
}

export class ReconciliationRequiredError extends Error {
  constructor(
    public readonly affectedMarks: DailyException[],
    message?: string
  ) {
    super(
      message ||
        `${affectedMarks.length} marked attendance record(s) fall inside the modified date range and require reconciliation.`
    );
    this.name = 'ReconciliationRequiredError';
  }
}

export async function findAffectedExceptionsForSlotChange(
  db: SQLiteDatabase,
  slot: Pick<TimetableSlot, 'id' | 'class_id' | 'day_of_week' | 'period_num' | 'subject_id' | 'start_minute' | 'end_minute' | 'effective_from' | 'effective_to'>,
  effectiveFrom: string | null,
  effectiveTo: string | null,
  changeKind: 'retire' | 'modify',
  nextSpec?: {
    dayOfWeek?: string;
    subjectId?: number;
    startMinute?: number | null;
    endMinute?: number | null;
  }
): Promise<DailyException[]> {
  if (changeKind === 'modify' && nextSpec) {
    const dayUnchanged = (nextSpec.dayOfWeek ?? slot.day_of_week) === slot.day_of_week;
    const subjUnchanged = (nextSpec.subjectId ?? slot.subject_id) === slot.subject_id;
    // Keeping same class_id, same weekday, and same subject preserves occurrence lookup automatically
    if (dayUnchanged && subjUnchanged) {
      return [];
    }
  }

  const inter = intersectRevisionWithScope(
    slot.effective_from,
    slot.effective_to,
    effectiveFrom,
    effectiveTo
  );
  if (!inter.hasOverlap) return [];

  const candidates = slot.class_id
    ? await db.getAllAsync<DailyException>(
        `SELECT * FROM DailyExceptions
         WHERE (class_id = ? OR (class_id IS NULL AND period_num = ? AND subject_id = ?))
         ORDER BY date ASC;`,
        [slot.class_id, slot.period_num, slot.subject_id]
      )
    : await db.getAllAsync<DailyException>(
        'SELECT * FROM DailyExceptions WHERE class_id IS NULL AND period_num = ? AND subject_id = ? ORDER BY date ASC;',
        [slot.period_num, slot.subject_id]
      );

  return candidates.filter((ex) => {
    if (inter.effectiveFrom && ex.date < inter.effectiveFrom) return false;
    if (inter.effectiveTo && ex.date > inter.effectiveTo) return false;
    const parsed = parseLocalIsoDate(ex.date);
    if (isNaN(parsed.getTime())) return false;
    return getDayOfWeek(parsed) === slot.day_of_week;
  });
}

interface ResolvedReconcilePlan {
  effectiveFrom: string | null;
  effectiveTo: string | null;
  preserveDates: string[];
  discardIds: number[];
  exhaustedAfterLastMark: boolean;
}

function buildReconcilePlan(
  affectedMarks: DailyException[],
  effectiveFrom: string | null,
  effectiveTo: string | null,
  reconcileMode?: ReconcileMarksMode
): ResolvedReconcilePlan {
  let nextFrom = effectiveFrom;
  const preserveDates: string[] = [];
  let discardIds: number[] = [];
  let exhaustedAfterLastMark = false;

  if (affectedMarks.length > 0 && reconcileMode) {
    if (reconcileMode === 'after_last_mark') {
      const maxDate = affectedMarks.map((m) => m.date).sort().pop()!;
      nextFrom = getNextIsoDate(maxDate);
      if (effectiveTo && nextFrom > effectiveTo) {
        exhaustedAfterLastMark = true;
      }
    } else if (reconcileMode === 'preserve_occurrences') {
      for (const m of affectedMarks) {
        if (!preserveDates.includes(m.date)) preserveDates.push(m.date);
      }
    } else if (reconcileMode === 'discard_marks') {
      discardIds = affectedMarks.map((m) => m.id);
    }
  }

  return {
    effectiveFrom: nextFrom,
    effectiveTo,
    preserveDates,
    discardIds,
    exhaustedAfterLastMark,
  };
}

async function insertPreservedSlotOccurrences(
  db: SQLiteDatabase,
  slot: TimetableSlot,
  dates: string[],
  nowIso: string
): Promise<void> {
  for (const pDate of dates) {
    await db.runAsync(
      `INSERT INTO TimetableSlots (
         class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
         subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?);`,
      [
        slot.class_id || generateClassId(),
        slot.day_of_week,
        slot.period_num,
        slot.end_period_num ?? null,
        slot.start_minute ?? null,
        slot.end_minute ?? null,
        slot.subject_id,
        pDate,
        pDate,
        (slot.attendance_units ?? 1) > 0 ? slot.attendance_units! : 1,
        slot.created_at || nowIso,
        nowIso,
      ]
    );
  }
}

function subtractExcludedDatesFromRange(
  effectiveFrom: string | null,
  effectiveTo: string | null,
  excludedDates: string[]
): Array<{ effective_from: string | null; effective_to: string | null }> {
  let pieces: Array<{ effective_from: string | null; effective_to: string | null }> = [
    { effective_from: effectiveFrom, effective_to: effectiveTo },
  ];
  for (const d of [...excludedDates].sort()) {
    const nextPieces: Array<{ effective_from: string | null; effective_to: string | null }> = [];
    for (const p of pieces) {
      const split = splitRevisionForEditRange(p, d, d);
      if (split.before) nextPieces.push(split.before);
      if (split.after) nextPieces.push(split.after);
    }
    pieces = nextPieces;
  }
  return pieces;
}

export async function updateSlotRevision(
  db: SQLiteDatabase,
  slotId: number,
  updates: {
    dayOfWeek?: string;
    subjectId?: number;
    startMinute: number;
    endMinute: number;
    attendanceUnits?: number;
  },
  scope: ScheduleScopeSpec,
  options?: { extendBounds?: boolean; reconcileMode?: ReconcileMarksMode; requireReconciliation?: boolean }
): Promise<number> {
  const check = validateTimeInterval(updates.startMinute, updates.endMinute);
  if (!check.valid) throw new Error(check.error);

  const existing = await db.getFirstAsync<TimetableSlot>(
    'SELECT * FROM TimetableSlots WHERE id = ?;',
    [slotId]
  );
  if (!existing) throw new Error('Schedule revision not found.');

  // Clamp edit range to existing revision bounds unless caller explicitly asks to extend bounds (Bug 6)
  const clampedScope = clampScopeToRevision(scope, existing, options?.extendBounds);
  const boundedFrom = clampedScope.effectiveFrom;
  const boundedTo = clampedScope.effectiveTo;

  const targetDay = updates.dayOfWeek ?? existing.day_of_week;
  const targetSubjectId = updates.subjectId ?? existing.subject_id;
  const isSubjectChange = targetSubjectId !== existing.subject_id;
  const preserveClassId = !isSubjectChange;
  const nextClassId = isSubjectChange
    ? generateClassId()
    : existing.class_id || generateClassId();
  const existingUnits = existing.attendance_units ?? 1;
  const units =
    updates.attendanceUnits && updates.attendanceUnits > 0
      ? updates.attendanceUnits
      : existingUnits > 0
        ? existingUnits
        : 1;

  // Check manual attendance reconciliation when moving weekday or replacing subject (Bug 4)
  const affectedMarks = await findAffectedExceptionsForSlotChange(
    db,
    existing,
    boundedFrom,
    boundedTo,
    'modify',
    {
      dayOfWeek: targetDay,
      subjectId: targetSubjectId,
      startMinute: updates.startMinute,
      endMinute: updates.endMinute,
    }
  );

  if (affectedMarks.length > 0 && !options?.reconcileMode && options?.requireReconciliation) {
    throw new ReconciliationRequiredError(affectedMarks);
  }

  const reconcilePlan = buildReconcilePlan(
    affectedMarks,
    boundedFrom,
    boundedTo,
    options?.reconcileMode
  );
  if (reconcilePlan.exhaustedAfterLastMark) {
    const maxDate = affectedMarks.map((m) => m.date).sort().pop()!;
    throw new Error(
      `Starting after last recorded mark (${maxDate}) exceeds revision end date (${reconcilePlan.effectiveTo}).`
    );
  }

  let newId = existing.id;
  await db.withTransactionAsync(async () => {
    const nowIso = new Date().toISOString();
    for (const exId of reconcilePlan.discardIds) {
      await db.runAsync('DELETE FROM DailyExceptions WHERE id = ?;', [exId]);
    }

    if (
      scope.type === 'whole_semester' &&
      options?.reconcileMode !== 'after_last_mark' &&
      reconcilePlan.preserveDates.length === 0
    ) {
      if (isSubjectChange && existing.class_id && (!options?.reconcileMode || options.reconcileMode === 'discard_marks')) {
        await deleteRevisionMarks(db, existing);
      }
      await db.runAsync(
        `UPDATE TimetableSlots
         SET class_id = ?, day_of_week = ?, subject_id = ?, start_minute = ?, end_minute = ?,
             attendance_units = ?, needs_resolution = 0, updated_at = ?
         WHERE id = ?;`,
        [
          nextClassId,
          targetDay,
          targetSubjectId,
          updates.startMinute,
          updates.endMinute,
          units,
          nowIso,
          existing.id,
        ]
      );
      newId = existing.id;
    } else if (reconcilePlan.preserveDates.length > 0) {
      // Exclude preserved dates from the replacement revision so the original class keeps exclusive ownership (Bug 2)
      const excludeDates =
        targetDay === existing.day_of_week ? reconcilePlan.preserveDates : [];
      const rangePieces = subtractExcludedDatesFromRange(
        boundedFrom,
        boundedTo,
        excludeDates
      );
      await cutoutSlotForEditRange(db, existing, boundedFrom, boundedTo);
      const repClassId = preserveClassId
        ? existing.class_id || generateClassId()
        : generateClassId();
      for (const piece of rangePieces) {
        const res = await db.runAsync(
          `INSERT INTO TimetableSlots (
             class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
             subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?);`,
          [
            repClassId,
            targetDay,
            existing.period_num,
            existing.end_period_num ?? null,
            updates.startMinute,
            updates.endMinute,
            targetSubjectId,
            piece.effective_from,
            piece.effective_to,
            units,
            nowIso,
            nowIso,
          ]
        );
        newId = res.lastInsertRowId;
      }

      await insertPreservedSlotOccurrences(db, existing, reconcilePlan.preserveDates, nowIso);
    } else {
      newId = await replaceSlotInScope(db, existing, {
        subjectId: targetSubjectId,
        dayOfWeek: targetDay,
        periodNum: existing.period_num,
        endPeriodNum: existing.end_period_num,
        startMinute: updates.startMinute,
        endMinute: updates.endMinute,
        attendanceUnits: units,
        effectiveFrom: reconcilePlan.effectiveFrom,
        effectiveTo: reconcilePlan.effectiveTo,
        preserveClassId,
      });
    }

    await refreshNeedsResolutionForDay(db, existing.day_of_week);
    if (targetDay !== existing.day_of_week) {
      await refreshNeedsResolutionForDay(db, targetDay);
    }
  });

  return newId;
}

export async function countExceptionsForClassInRange(
  db: SQLiteDatabase,
  classId: string | null | undefined,
  effectiveFrom: string | null,
  effectiveTo: string | null
): Promise<DailyException[]> {
  if (!classId) return [];
  const rows = await db.getAllAsync<DailyException>(
    'SELECT * FROM DailyExceptions WHERE class_id = ? ORDER BY date DESC;',
    [classId]
  );
  return rows.filter((r) => {
    if (effectiveFrom && r.date < effectiveFrom) return false;
    if (effectiveTo && r.date > effectiveTo) return false;
    return true;
  });
}

export interface AtomicConflictResolutionInput {
  action: 'shorten_incoming' | 'shorten_existing' | 'shift_existing' | 'replace_existing';
  candidate: {
    editingSlotId: number | null;
    dayOfWeek: string;
    subjectId: number;
    startMinute: number;
    endMinute: number;
    units: number;
    scope: ScheduleScopeSpec;
  };
  conflictingSlotId: number;
  updatedExistingTimes?: { start_minute: number; end_minute: number };
  extendBounds?: boolean;
  reconcileMode?: ReconcileMarksMode;
  requireReconciliation?: boolean;
}

/**
 * Executes conflict resolution (adjusting/retiring existing slot + saving incoming slot
 * + final overlap verification) inside a single atomic SQLite transaction.
 */
export async function resolveScheduleConflictAtomic(
  db: SQLiteDatabase,
  input: AtomicConflictResolutionInput
): Promise<number> {
  const { action, candidate, conflictingSlotId, updatedExistingTimes } = input;
  const checkCand = validateTimeInterval(candidate.startMinute, candidate.endMinute);
  if (!checkCand.valid) throw new Error(checkCand.error);

  const existingRow = await db.getFirstAsync<TimetableSlot>(
    'SELECT * FROM TimetableSlots WHERE id = ?;',
    [conflictingSlotId]
  );
  if ((action === 'shorten_existing' || action === 'shift_existing') && !existingRow) {
    throw new Error('Conflicting schedule revision no longer exists.');
  }

  let editingRow: TimetableSlot | null = null;
  let clampedCandScope: ScheduleScopeSpec = candidate.scope;
  if (candidate.editingSlotId !== null) {
    editingRow = await db.getFirstAsync<TimetableSlot>(
      'SELECT * FROM TimetableSlots WHERE id = ?;',
      [candidate.editingSlotId]
    );
    if (!editingRow) throw new Error('Edited schedule revision no longer exists.');
    clampedCandScope = clampScopeToRevision(candidate.scope, editingRow, input.extendBounds);
  }

  let editingFrom = clampedCandScope.effectiveFrom;
  const editingTo = clampedCandScope.effectiveTo;

  let affectedExisting: DailyException[] = [];
  if (action === 'replace_existing' && existingRow) {
    const interExisting = intersectRevisionWithScope(
      existingRow.effective_from,
      existingRow.effective_to,
      clampedCandScope.effectiveFrom,
      clampedCandScope.effectiveTo
    );
    if (interExisting.hasOverlap) {
      affectedExisting = await findAffectedExceptionsForSlotChange(
        db,
        existingRow,
        interExisting.effectiveFrom,
        interExisting.effectiveTo,
        'retire'
      );
    }
  }

  const affectedEditing = editingRow
    ? await findAffectedExceptionsForSlotChange(db, editingRow, editingFrom, editingTo, 'modify', {
        dayOfWeek: candidate.dayOfWeek,
        subjectId: candidate.subjectId,
        startMinute: candidate.startMinute,
        endMinute: candidate.endMinute,
      })
    : [];

  const affectedById = new Map<number, DailyException>();
  for (const m of [...affectedExisting, ...affectedEditing]) {
    affectedById.set(m.id, m);
  }
  const combinedAffected = Array.from(affectedById.values()).sort((a, b) =>
    a.date.localeCompare(b.date)
  );

  if (combinedAffected.length > 0 && !input.reconcileMode && input.requireReconciliation) {
    throw new ReconciliationRequiredError(combinedAffected);
  }

  const effectiveScope: ScheduleScopeSpec = { ...clampedCandScope };
  const preserveExistingDates: string[] = [];
  const preserveEditingDates: string[] = [];
  const discardIds: number[] = [];

  if (combinedAffected.length > 0 && input.reconcileMode) {
    if (input.reconcileMode === 'after_last_mark') {
      const maxDate = combinedAffected.map((m) => m.date).sort().pop()!;
      const nextFrom = getNextIsoDate(maxDate);
      if (effectiveScope.effectiveTo && nextFrom > effectiveScope.effectiveTo) {
        throw new Error(
          `Starting after last recorded mark (${maxDate}) exceeds selected end date (${effectiveScope.effectiveTo}).`
        );
      }
      effectiveScope.type = 'custom_range';
      effectiveScope.effectiveFrom = nextFrom;
      editingFrom = nextFrom;
    } else if (input.reconcileMode === 'preserve_occurrences') {
      for (const m of affectedExisting) {
        if (!preserveExistingDates.includes(m.date)) preserveExistingDates.push(m.date);
      }
      for (const m of affectedEditing) {
        if (!preserveEditingDates.includes(m.date)) preserveEditingDates.push(m.date);
      }
    } else if (input.reconcileMode === 'discard_marks') {
      for (const m of combinedAffected) discardIds.push(m.id);
    }
  }

  let savedSlotId = 0;

  await db.withTransactionAsync(async () => {
    const nowIso = new Date().toISOString();
    for (const exId of discardIds) {
      await db.runAsync('DELETE FROM DailyExceptions WHERE id = ?;', [exId]);
    }

    if (action === 'shorten_existing' || action === 'shift_existing') {
      if (!updatedExistingTimes) {
        throw new Error('Updated times for existing class are required.');
      }
      const checkEx = validateTimeInterval(
        updatedExistingTimes.start_minute,
        updatedExistingTimes.end_minute
      );
      if (!checkEx.valid) throw new Error(checkEx.error);

      if (effectiveScope.type === 'whole_semester' && !editingRow) {
        await db.runAsync(
          `UPDATE TimetableSlots
           SET start_minute = ?, end_minute = ?, needs_resolution = 0, updated_at = ?
           WHERE id = ?;`,
          [
            updatedExistingTimes.start_minute,
            updatedExistingTimes.end_minute,
            nowIso,
            existingRow!.id,
          ]
        );
      } else {
        const interEx = intersectRevisionWithScope(
          existingRow!.effective_from,
          existingRow!.effective_to,
          effectiveScope.effectiveFrom,
          effectiveScope.effectiveTo
        );
        if (interEx.hasOverlap) {
          await replaceSlotInScope(db, existingRow!, {
            subjectId: existingRow!.subject_id,
            dayOfWeek: existingRow!.day_of_week,
            periodNum: existingRow!.period_num,
            endPeriodNum: existingRow!.end_period_num,
            startMinute: updatedExistingTimes.start_minute,
            endMinute: updatedExistingTimes.end_minute,
            attendanceUnits: (existingRow!.attendance_units ?? 1) > 0 ? existingRow!.attendance_units! : 1,
            effectiveFrom: interEx.effectiveFrom,
            effectiveTo: interEx.effectiveTo,
            preserveClassId: true,
          });
        }
      }
    } else if (action === 'replace_existing' && existingRow) {
      if (effectiveScope.type === 'whole_semester' && !editingRow && preserveExistingDates.length === 0) {
        if (existingRow.class_id && (!input.reconcileMode || input.reconcileMode === 'discard_marks')) {
          await deleteRevisionMarks(db, existingRow);
        }
        await db.runAsync('DELETE FROM TimetableSlots WHERE id = ?;', [existingRow.id]);
      } else {
        const interExReplace = intersectRevisionWithScope(
          existingRow.effective_from,
          existingRow.effective_to,
          effectiveScope.effectiveFrom,
          effectiveScope.effectiveTo
        );
        if (interExReplace.hasOverlap) {
          await cutoutSlotForEditRange(
            db,
            existingRow,
            interExReplace.effectiveFrom,
            interExReplace.effectiveTo
          );
          await insertPreservedSlotOccurrences(db, existingRow, preserveExistingDates, nowIso);
        }
      }
    }

    // Apply incoming slot inside the same transaction
    const excludeFromIncoming = Array.from(
      new Set([
        ...preserveExistingDates,
        ...(candidate.dayOfWeek === editingRow?.day_of_week ? preserveEditingDates : []),
      ])
    );
    const isWholeIncoming =
      effectiveScope.type === 'whole_semester' &&
      preserveEditingDates.length === 0 &&
      excludeFromIncoming.length === 0;

    if (editingRow) {
      const isSubjectChange = candidate.subjectId !== editingRow.subject_id;
      if (isWholeIncoming) {
        if (isSubjectChange && editingRow.class_id && (!input.reconcileMode || input.reconcileMode === 'discard_marks')) {
          await deleteRevisionMarks(db, editingRow);
        }
        const nextClassId = isSubjectChange
          ? generateClassId()
          : editingRow.class_id || generateClassId();
        await db.runAsync(
          `UPDATE TimetableSlots
           SET class_id = ?, day_of_week = ?, subject_id = ?, start_minute = ?, end_minute = ?,
               attendance_units = ?, needs_resolution = 0, updated_at = ?
           WHERE id = ?;`,
          [
            nextClassId,
            candidate.dayOfWeek,
            candidate.subjectId,
            candidate.startMinute,
            candidate.endMinute,
            candidate.units,
            nowIso,
            editingRow.id,
          ]
        );
        savedSlotId = editingRow.id;
      } else {
        const rangePieces = subtractExcludedDatesFromRange(editingFrom, editingTo, excludeFromIncoming);
        await cutoutSlotForEditRange(db, editingRow, editingFrom, editingTo);
        const targetClassId = isSubjectChange
          ? generateClassId()
          : editingRow.class_id || generateClassId();
        for (const piece of rangePieces) {
          const res = await db.runAsync(
            `INSERT INTO TimetableSlots (
               class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
               subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?);`,
            [
              targetClassId,
              candidate.dayOfWeek,
              editingRow.period_num,
              editingRow.end_period_num ?? null,
              candidate.startMinute,
              candidate.endMinute,
              candidate.subjectId,
              piece.effective_from,
              piece.effective_to,
              candidate.units,
              nowIso,
              nowIso,
            ]
          );
          savedSlotId = res.lastInsertRowId;
        }
        await insertPreservedSlotOccurrences(db, editingRow, preserveEditingDates, nowIso);
      }
    } else {
      const rangePieces = subtractExcludedDatesFromRange(
        effectiveScope.effectiveFrom,
        effectiveScope.effectiveTo,
        excludeFromIncoming
      );
      const candClassId = generateClassId();
      for (const piece of rangePieces) {
        const res = await db.runAsync(
          `INSERT INTO TimetableSlots (
             class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
             subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
           ) VALUES (?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, 0, ?, ?);`,
          [
            candClassId,
            candidate.dayOfWeek,
            candidate.startMinute,
            candidate.endMinute,
            candidate.subjectId,
            piece.effective_from,
            piece.effective_to,
            candidate.units,
            nowIso,
            nowIso,
          ]
        );
        savedSlotId = res.lastInsertRowId;
      }
    }

    // Final invariant check inside transaction before commit: verify no remaining overlap on target day
    const dayRows = await db.getAllAsync<TimetableSlot>(
      'SELECT * FROM TimetableSlots WHERE day_of_week = ? AND needs_resolution = 0;',
      [candidate.dayOfWeek]
    );
    for (let i = 0; i < dayRows.length; i++) {
      for (let j = i + 1; j < dayRows.length; j++) {
        if (doSlotEntriesOverlapInTimeOrPeriod(dayRows[i], dayRows[j])) {
          throw new Error(
            `Schedule conflict remains on ${candidate.dayOfWeek}. Both changes were rolled back.`
          );
        }
      }
    }

    if (editingRow && editingRow.day_of_week !== candidate.dayOfWeek) {
      await refreshNeedsResolutionForDay(db, editingRow.day_of_week);
    }
    await refreshNeedsResolutionForDay(db, candidate.dayOfWeek);
  });

  return savedSlotId;
}

export async function applyShiftAllPeriods(
  db: SQLiteDatabase,
  plan: ShiftAllPlan,
  scope: ScheduleScopeSpec
): Promise<number> {
  if (!plan.valid) {
    throw new Error(plan.boundaryErrors[0] || 'Shift plan has unresolved conflicts.');
  }
  const nowIso = new Date().toISOString();
  let updatedCount = 0;

  await db.withTransactionAsync(async () => {
    const touchedDays = new Set<string>();
    for (const u of plan.updates) {
      const inter = intersectRevisionWithScope(
        u.revision.effective_from,
        u.revision.effective_to,
        scope.effectiveFrom,
        scope.effectiveTo
      );
      if (!inter.hasOverlap) continue;

      touchedDays.add(u.revision.day_of_week);
      const boundsUnchanged =
        inter.effectiveFrom === (u.revision.effective_from ?? null) &&
        inter.effectiveTo === (u.revision.effective_to ?? null);

      if (scope.type === 'whole_semester' || boundsUnchanged) {
        await db.runAsync(
          `UPDATE TimetableSlots
           SET start_minute = ?, end_minute = ?, updated_at = ?
           WHERE id = ?;`,
          [u.newStartMinute, u.newEndMinute, nowIso, u.revision.id]
        );
      } else {
        await replaceSlotInScope(db, u.revision as TimetableSlot, {
          subjectId: u.revision.subject_id,
          dayOfWeek: u.revision.day_of_week,
          periodNum: u.revision.period_num,
          endPeriodNum: u.revision.end_period_num,
          startMinute: u.newStartMinute,
          endMinute: u.newEndMinute,
          attendanceUnits: u.revision.attendance_units > 0 ? u.revision.attendance_units : 1,
          effectiveFrom: inter.effectiveFrom,
          effectiveTo: inter.effectiveTo,
          preserveClassId: true,
        });
      }
      updatedCount++;
    }
    for (const day of touchedDays) {
      await refreshNeedsResolutionForDay(db, day);
    }
  });

  return updatedCount;
}

export async function deleteSlot(db: SQLiteDatabase, id: number): Promise<void> {
  const existing = await db.getFirstAsync<TimetableSlot>(
    'SELECT * FROM TimetableSlots WHERE id = ?;',
    [id]
  );
  await db.runAsync('DELETE FROM TimetableSlots WHERE id = ?;', [id]);
  if (existing) {
    await refreshNeedsResolutionForDay(db, existing.day_of_week);
  }
}

export async function deleteSlotWholeSemester(db: SQLiteDatabase, id: number): Promise<void> {
  const target = await db.getFirstAsync<TimetableSlot>(
    'SELECT * FROM TimetableSlots WHERE id = ?;',
    [id]
  );
  if (!target) return;

  await db.withTransactionAsync(async () => {
    if ((target.needs_resolution ?? 0) === 1 || !target.class_id) {
      await db.runAsync('DELETE FROM TimetableSlots WHERE id = ?;', [target.id]);
    } else {
      // Delete ONLY this logical class and its revisions, preserving other subjects on the same day (Bug 1)
      await db.runAsync('DELETE FROM TimetableSlots WHERE class_id = ?;', [target.class_id]);
    }
    await refreshNeedsResolutionForDay(db, target.day_of_week);
  });
}

export async function deleteSlotProspective(
  db: SQLiteDatabase,
  id: number,
  effectiveDate: string = formatDate(new Date())
): Promise<void> {
  const target = await db.getFirstAsync<TimetableSlot>(
    'SELECT * FROM TimetableSlots WHERE id = ?;',
    [id]
  );
  await closeOrDeleteSlotForProspectiveChange(db, id, effectiveDate);
  if (target) {
    await refreshNeedsResolutionForDay(db, target.day_of_week);
  }
}

export async function retireSlotInScope(
  db: SQLiteDatabase,
  slotId: number,
  scope: ScheduleScopeSpec,
  options?: { wholeSemesterDelete?: boolean; reconcileMode?: ReconcileMarksMode; requireReconciliation?: boolean }
): Promise<void> {
  const target = await db.getFirstAsync<TimetableSlot>(
    'SELECT * FROM TimetableSlots WHERE id = ?;',
    [slotId]
  );
  if (!target) return;

  const isWhole = options?.wholeSemesterDelete || scope.type === 'whole_semester';
  const sharedClassScope = Boolean(target.class_id && (target.needs_resolution ?? 0) === 0);

  // When removing a whole logical class, inspect marks across ALL revisions of that class_id (Bug 1)
  const revisionsToCheck: TimetableSlot[] =
    isWhole && sharedClassScope
      ? await db.getAllAsync<TimetableSlot>(
          `SELECT * FROM TimetableSlots WHERE class_id = ?
           ORDER BY COALESCE(effective_from, '0000-01-01') ASC, id ASC;`,
          [target.class_id!]
        )
      : [target];
  if (!revisionsToCheck.some((r) => r.id === target.id)) {
    revisionsToCheck.push(target);
  }

  const affectedById = new Map<number, DailyException>();
  const affectedByRevId = new Map<number, DailyException[]>();
  for (const rev of revisionsToCheck) {
    const revFrom = isWhole ? (rev.effective_from ?? null) : scope.effectiveFrom;
    const revTo = isWhole ? (rev.effective_to ?? null) : scope.effectiveTo;
    const revMarks = await findAffectedExceptionsForSlotChange(
      db,
      rev,
      revFrom,
      revTo,
      'retire'
    );
    if (revMarks.length > 0) {
      affectedByRevId.set(rev.id, revMarks);
      for (const m of revMarks) {
        affectedById.set(m.id, m);
      }
    }
  }

  const affectedMarks = Array.from(affectedById.values()).sort((a, b) =>
    a.date.localeCompare(b.date)
  );
  if (affectedMarks.length > 0 && !options?.reconcileMode && options?.requireReconciliation) {
    throw new ReconciliationRequiredError(affectedMarks);
  }

  const reconcilePlan = buildReconcilePlan(
    affectedMarks,
    isWhole ? null : scope.effectiveFrom,
    isWhole ? null : scope.effectiveTo,
    options?.reconcileMode
  );
  if (!isWhole && reconcilePlan.exhaustedAfterLastMark) {
    return; // Nothing after last mark to retire
  }

  await db.withTransactionAsync(async () => {
    const nowIso = new Date().toISOString();
    const touchedDays = new Set<string>(revisionsToCheck.map((r) => r.day_of_week));

    for (const exId of reconcilePlan.discardIds) {
      await db.runAsync('DELETE FROM DailyExceptions WHERE id = ?;', [exId]);
    }

    if (
      isWhole &&
      options?.reconcileMode !== 'after_last_mark' &&
      reconcilePlan.preserveDates.length === 0
    ) {
      if (!sharedClassScope) {
        await db.runAsync('DELETE FROM TimetableSlots WHERE id = ?;', [target.id]);
      } else {
        await db.runAsync('DELETE FROM TimetableSlots WHERE class_id = ?;', [target.class_id!]);
      }
    } else if (options?.reconcileMode === 'after_last_mark' && affectedMarks.length > 0) {
      const cutFrom = getNextIsoDate(affectedMarks.map((m) => m.date).sort().pop()!);
      for (const rev of revisionsToCheck) {
        const revTo = isWhole ? (rev.effective_to ?? null) : scope.effectiveTo;
        if (revTo && cutFrom > revTo) continue;
        await cutoutSlotForEditRange(db, rev, cutFrom, revTo);
      }
    } else if (options?.reconcileMode === 'preserve_occurrences' && affectedMarks.length > 0) {
      for (const rev of revisionsToCheck) {
        const revFrom = isWhole ? (rev.effective_from ?? null) : scope.effectiveFrom;
        const revTo = isWhole ? (rev.effective_to ?? null) : scope.effectiveTo;
        await cutoutSlotForEditRange(db, rev, revFrom, revTo);

        const revMarks = affectedByRevId.get(rev.id) ?? [];
        const revDates = Array.from(new Set(revMarks.map((m) => m.date))).sort();
        await insertPreservedSlotOccurrences(db, rev, revDates, nowIso);
      }
    } else {
      await cutoutSlotForEditRange(db, target, scope.effectiveFrom, scope.effectiveTo);
    }

    for (const day of touchedDays) {
      await refreshNeedsResolutionForDay(db, day);
    }
  });
}

export async function resolveSlotConflict(
  db: SQLiteDatabase,
  keepSlotId: number,
  mode: 'prospective' | 'retrospective',
  effectiveDate: string = formatDate(new Date())
): Promise<void> {
  const keepSlot = await db.getFirstAsync<TimetableSlot>(
    'SELECT * FROM TimetableSlots WHERE id = ?;',
    [keepSlotId]
  );
  if (!keepSlot) return;

  await db.withTransactionAsync(async () => {
    const nowIso = new Date().toISOString();
    if (mode === 'retrospective') {
      await deleteOverlappingSlotsForWholeSemester(
        db,
        keepSlot.day_of_week,
        keepSlot,
        keepSlot.id
      );
      await db.runAsync(
        'UPDATE TimetableSlots SET effective_from = NULL, effective_to = NULL, needs_resolution = 0, updated_at = ? WHERE id = ?;',
        [nowIso, keepSlot.id]
      );
    } else {
      const sameDayActive = await db.getAllAsync<TimetableSlot>(
        'SELECT * FROM TimetableSlots WHERE day_of_week = ? AND effective_to IS NULL;',
        [keepSlot.day_of_week]
      );

      let hadHistoricalOverlap = false;
      for (const row of sameDayActive) {
        if (row.id === keepSlot.id) continue;
        if (
          doSlotEntriesOverlapInTimeOrPeriod(
            { ...keepSlot, effective_from: null, effective_to: null },
            { ...row, effective_from: null, effective_to: null }
          )
        ) {
          if (!row.effective_from || row.effective_from < effectiveDate) {
            hadHistoricalOverlap = true;
          }
          await closeOrDeleteSlotForProspectiveChange(db, row.id, effectiveDate);
        }
      }

      if ((keepSlot.needs_resolution ?? 0) === 1 && hadHistoricalOverlap && (!keepSlot.effective_from || keepSlot.effective_from < effectiveDate)) {
        const prevDate = getPreviousDateStr(effectiveDate);
        const keepClassId = keepSlot.class_id || generateClassId();
        await db.runAsync(
          `INSERT INTO TimetableSlots (
             class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
             subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?);`,
          [
            keepClassId,
            keepSlot.day_of_week,
            keepSlot.period_num,
            keepSlot.end_period_num ?? null,
            keepSlot.start_minute ?? null,
            keepSlot.end_minute ?? null,
            keepSlot.subject_id,
            keepSlot.effective_from ?? null,
            prevDate,
            (keepSlot.attendance_units ?? 1) > 0 ? (keepSlot.attendance_units ?? 1) : 1,
            keepSlot.created_at || nowIso,
            nowIso,
          ]
        );
        await db.runAsync(
          'UPDATE TimetableSlots SET class_id = ?, effective_from = ?, effective_to = NULL, needs_resolution = 0, updated_at = ? WHERE id = ?;',
          [keepClassId, effectiveDate, nowIso, keepSlot.id]
        );
      } else {
        await db.runAsync(
          'UPDATE TimetableSlots SET effective_from = COALESCE(effective_from, ?), effective_to = NULL, needs_resolution = 0, updated_at = ? WHERE id = ?;',
          [effectiveDate, nowIso, keepSlot.id]
        );
      }
    }

    await refreshNeedsResolutionForDay(db, keepSlot.day_of_week);
  });
}

export async function deleteSlotByDayAndPeriod(
  db: SQLiteDatabase,
  dayOfWeek: string,
  periodNum: number
): Promise<void> {
  await db.runAsync(
    'DELETE FROM TimetableSlots WHERE day_of_week = ? AND period_num = ?;',
    [dayOfWeek, periodNum]
  );
  await refreshNeedsResolutionForDay(db, dayOfWeek);
}

export async function bulkInsertSlots(
  db: SQLiteDatabase,
  slots: {
    day_of_week: string;
    period_num: number;
    end_period_num?: number | null;
    start_minute?: number | null;
    end_minute?: number | null;
    subject_id: number;
  }[]
): Promise<void> {
  await db.withTransactionAsync(async () => {
    for (const s of slots) {
      await addSlot(db, s.day_of_week, s.period_num, s.subject_id, {
        endPeriodNum: s.end_period_num ?? null,
        startMinute: s.start_minute ?? null,
        endMinute: s.end_minute ?? null,
        onConflict: 'replace_retrospective',
      });
    }
  });
}

/**
 * Legacy-compatible transactional timetable importer.
 * Never silently converts an existing theory subject into a lab (or vice versa).
 */
export async function importTimetableData(
  db: SQLiteDatabase,
  data: ValidatedTimetableData,
  options?: {
    effectiveFrom?: string | null;
    onConflict?: SlotConflictResolution;
  }
): Promise<ImportTimetableResult> {
  const effectiveFrom = options?.effectiveFrom ?? null;
  const onConflict = options?.onConflict ?? 'fail';
  const targetEffectiveFrom = resolveTargetEffectiveFrom(effectiveFrom, onConflict);

  const dedupedMap = new Map<
    string,
    {
      day: string;
      period_number: number;
      end_period_number: number | null;
      start_minute: number | null;
      end_minute: number | null;
      subject_raw: string;
      is_lab: boolean;
      attendance_units: number;
    }
  >();

  for (const rawSlot of data.slots) {
    const endPeriod =
      rawSlot.end_period_number != null && rawSlot.end_period_number > rawSlot.period_number
        ? rawSlot.end_period_number
        : null;
    const trimmedName = rawSlot.subject_raw.trim();
    const startMin =
      rawSlot.start_time !== undefined
        ? parseClockTimeToMinutes(rawSlot.start_time, false)
        : null;
    const endMin =
      rawSlot.end_time !== undefined
        ? parseClockTimeToMinutes(rawSlot.end_time, true)
        : null;

    const dedupeKey =
      startMin !== null && endMin !== null
        ? `${rawSlot.day}|${startMin}-${endMin}|${normalizeSubjectKey(trimmedName)}`
        : `${rawSlot.day}|${rawSlot.period_number}|${endPeriod ?? rawSlot.period_number}|${normalizeSubjectKey(trimmedName)}`;

    const existing = dedupedMap.get(dedupeKey);
    if (existing) {
      existing.is_lab = existing.is_lab || rawSlot.is_lab;
    } else {
      dedupedMap.set(dedupeKey, {
        day: rawSlot.day,
        period_number: rawSlot.period_number,
        end_period_number: endPeriod,
        start_minute: startMin,
        end_minute: endMin,
        subject_raw: trimmedName,
        is_lab: rawSlot.is_lab,
        attendance_units: rawSlot.attendance_units ?? 1,
      });
    }
  }

  const normalizedSlots = Array.from(dedupedMap.values());

  for (const s of normalizedSlots) {
    if (s.start_minute === null || s.end_minute === null) {
      const resolved = await resolveSlotMinutesFromTemplates(
        db,
        s.day,
        s.period_number,
        s.end_period_number,
        s.start_minute,
        s.end_minute
      );
      s.start_minute = resolved.startMinute;
      s.end_minute = resolved.endMinute;
    }
  }

  // Reject conflicting overlapping slots inside the incoming payload itself
  for (let i = 0; i < normalizedSlots.length; i++) {
    for (let j = i + 1; j < normalizedSlots.length; j++) {
      const a = normalizedSlots[i];
      const b = normalizedSlots[j];
      if (a.day !== b.day) continue;
      if (
        doSlotEntriesOverlapInTimeOrPeriod(
          {
            day_of_week: a.day,
            period_num: a.period_number,
            end_period_num: a.end_period_number,
            start_minute: a.start_minute,
            end_minute: a.end_minute,
            effective_from: null,
            effective_to: null,
          },
          {
            day_of_week: b.day,
            period_num: b.period_number,
            end_period_num: b.end_period_number,
            start_minute: b.start_minute,
            end_minute: b.end_minute,
            effective_from: null,
            effective_to: null,
          }
        )
      ) {
        throw new Error(
          `Conflicting overlapping slots in JSON on ${a.day}: "${a.subject_raw}" and "${b.subject_raw}".`
        );
      }
    }
  }

  const existingSubjects = await getAllSubjects(db);
  const subjectByNormalized = new Map<string, Subject>();
  for (const subj of existingSubjects) {
    subjectByNormalized.set(normalizeSubjectKey(subj.name), subj);
  }

  // Block automatic theory <-> lab conversion
  for (const slot of normalizedSlots) {
    const existingSubj = subjectByNormalized.get(normalizeSubjectKey(slot.subject_raw));
    if (existingSubj) {
      const incomingType = slot.is_lab ? 'lab' : 'theory';
      if (existingSubj.type !== incomingType) {
        throw new Error(
          `Subject "${existingSubj.name}" already exists as ${existingSubj.type}, but imported row is marked as ${incomingType}. Use the review importer or rename the lab.`
        );
      }
    }
  }

  const existingAllSlots = await getAllSlots(db);
  const existingActive = existingAllSlots.filter((s) => s.effective_to === null);
  const existingClosed = existingAllSlots.filter((s) => s.effective_to !== null);

  if (onConflict === 'fail') {
    const conflicts: TimetableConflict[] = [];
    for (const slot of normalizedSlots) {
      const cand = {
        day_of_week: slot.day,
        period_num: slot.period_number,
        end_period_num: slot.end_period_number,
        start_minute: slot.start_minute,
        end_minute: slot.end_minute,
        effective_from: targetEffectiveFrom,
        effective_to: null,
      };
      const overlapsActive = existingActive.filter((ex) =>
        doSlotEntriesOverlapInTimeOrPeriod(cand, ex)
      );
      const overlapsClosed =
        targetEffectiveFrom === null
          ? existingClosed.filter((ex) =>
              doSlotEntriesOverlapInTimeOrPeriod(
                { ...cand, effective_from: null, effective_to: null },
                { ...ex, effective_from: null, effective_to: null }
              )
            )
          : [];
      const existingSubj = subjectByNormalized.get(normalizeSubjectKey(slot.subject_raw));

      const isIdempotentMatch =
        overlapsActive.length === 1 &&
        (overlapsActive[0].needs_resolution ?? 0) === 0 &&
        existingSubj !== undefined &&
        overlapsActive[0].subject_id === existingSubj.id &&
        overlapsActive[0].start_minute === slot.start_minute &&
        overlapsActive[0].end_minute === slot.end_minute &&
        doesEffectiveStartCover(overlapsActive[0].effective_from, targetEffectiveFrom) &&
        overlapsClosed.length === 0;

      if (isIdempotentMatch) continue;

      for (const ex of [...overlapsActive, ...overlapsClosed]) {
        conflicts.push({
          day: slot.day,
          periodNum: slot.period_number,
          endPeriodNum: slot.end_period_number,
          startMinute: slot.start_minute,
          endMinute: slot.end_minute,
          existingSlotId: ex.id,
          existingClassId: ex.class_id,
          existingPeriodNum: ex.period_num,
          existingEndPeriodNum: ex.end_period_num ?? null,
          existingStartMinute: ex.start_minute ?? null,
          existingEndMinute: ex.end_minute ?? null,
          existingSubjectId: ex.subject_id,
          existingSubjectName: ex.subject_name,
          incomingSubjectName: slot.subject_raw,
        });
      }
    }

    if (conflicts.length > 0) {
      return {
        importedSubjects: 0,
        addedSlots: 0,
        skippedDuplicates: 0,
        replacedSlots: 0,
        conflicts,
      };
    }
  }

  let importedSubjects = 0;
  let addedSlots = 0;
  let skippedDuplicates = 0;
  let replacedSlots = 0;
  const nowIso = new Date().toISOString();

  await db.withTransactionAsync(async () => {
    const resolvedSubjects = new Map<string, { id: number; name: string; type: 'theory' | 'lab' }>();
    for (const s of await getAllSubjects(db)) {
      resolvedSubjects.set(normalizeSubjectKey(s.name), {
        id: s.id,
        name: s.name,
        type: s.type,
      });
    }

    for (const slot of normalizedSlots) {
      const norm = normalizeSubjectKey(slot.subject_raw);
      if (!resolvedSubjects.has(norm)) {
        const type: 'theory' | 'lab' = slot.is_lab ? 'lab' : 'theory';
        const res = await db.runAsync('INSERT INTO Subjects (name, type) VALUES (?, ?);', [
          slot.subject_raw,
          type,
        ]);
        resolvedSubjects.set(norm, { id: res.lastInsertRowId, name: slot.subject_raw, type });
        importedSubjects++;
      }
    }

    const touchedDays = new Set<string>();

    for (const slot of normalizedSlots) {
      const subjectInfo = resolvedSubjects.get(normalizeSubjectKey(slot.subject_raw))!;
      const cand = {
        day_of_week: slot.day,
        period_num: slot.period_number,
        end_period_num: slot.end_period_number,
        start_minute: slot.start_minute,
        end_minute: slot.end_minute,
        effective_from: targetEffectiveFrom,
        effective_to: null,
      };

      const currentOnDay = await db.getAllAsync<TimetableSlot>(
        'SELECT * FROM TimetableSlots WHERE day_of_week = ? ORDER BY id ASC;',
        [slot.day]
      );
      const overlappingActive = currentOnDay.filter(
        (ex) => ex.effective_to === null && doSlotEntriesOverlapInTimeOrPeriod(cand, ex)
      );
      const overlappingClosed =
        targetEffectiveFrom === null
          ? currentOnDay.filter(
              (ex) =>
                ex.effective_to !== null &&
                doSlotEntriesOverlapInTimeOrPeriod(
                  { ...cand, effective_from: null, effective_to: null },
                  { ...ex, effective_from: null, effective_to: null }
                )
            )
          : [];

      const isExactIdempotentMatch =
        overlappingActive.length === 1 &&
        (overlappingActive[0].needs_resolution ?? 0) === 0 &&
        overlappingActive[0].subject_id === subjectInfo.id &&
        overlappingActive[0].start_minute === slot.start_minute &&
        overlappingActive[0].end_minute === slot.end_minute &&
        doesEffectiveStartCover(overlappingActive[0].effective_from, targetEffectiveFrom) &&
        overlappingClosed.length === 0;

      if (isExactIdempotentMatch) {
        skippedDuplicates++;
        continue;
      }

      if (onConflict === 'replace_retrospective') {
        const deleted = await deleteOverlappingSlotsForWholeSemester(db, slot.day, cand);
        if (deleted > 0) replacedSlots += deleted;
        await db.runAsync(
          `INSERT INTO TimetableSlots (
             class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
             subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 0, ?, ?);`,
          [
            generateClassId(),
            slot.day,
            slot.period_number,
            slot.end_period_number,
            slot.start_minute,
            slot.end_minute,
            subjectInfo.id,
            slot.attendance_units,
            nowIso,
            nowIso,
          ]
        );
        touchedDays.add(slot.day);
        addedSlots++;
      } else {
        const changeDate = effectiveFrom ?? formatDate(new Date());
        for (const existing of overlappingActive) {
          await closeOrDeleteSlotForProspectiveChange(db, existing.id, changeDate);
          replacedSlots++;
        }
        await db.runAsync(
          `INSERT INTO TimetableSlots (
             class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
             subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 0, ?, ?);`,
          [
            generateClassId(),
            slot.day,
            slot.period_number,
            slot.end_period_number,
            slot.start_minute,
            slot.end_minute,
            subjectInfo.id,
            overlappingActive.length > 0 && onConflict === 'replace_prospective'
              ? changeDate
              : effectiveFrom,
            slot.attendance_units,
            nowIso,
            nowIso,
          ]
        );
        touchedDays.add(slot.day);
        addedSlots++;
      }
    }

    for (const day of touchedDays) {
      await refreshNeedsResolutionForDay(db, day);
    }
  });

  return {
    importedSubjects,
    addedSlots,
    skippedDuplicates,
    replacedSlots,
    conflicts: [],
  };
}

// ============================================================
// Daily Exceptions (Keyed by stable class_id + date, with legacy fallback)
// ============================================================

export async function getExceptionsForDate(
  db: SQLiteDatabase,
  date: string
): Promise<DailyException[]> {
  return db.getAllAsync<DailyException>(
    'SELECT * FROM DailyExceptions WHERE date = ?;',
    [date]
  );
}

export async function setException(
  db: SQLiteDatabase,
  date: string,
  periodNum: number,
  subjectId: number,
  status: 'absent' | 'cancelled',
  options?: {
    classId?: string | null;
    startMinute?: number | null;
    endMinute?: number | null;
    units?: number;
  }
): Promise<void> {
  const classId = options?.classId ?? null;
  const units = options?.units && options.units > 0 ? options.units : 1;

  if (classId) {
    await db.runAsync(
      `INSERT INTO DailyExceptions (date, period_num, class_id, subject_id, start_minute, end_minute, units, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(date, class_id) WHERE class_id IS NOT NULL DO UPDATE SET
         status = excluded.status,
         period_num = excluded.period_num,
         start_minute = excluded.start_minute,
         end_minute = excluded.end_minute,
         units = excluded.units;`,
      [
        date,
        periodNum,
        classId,
        subjectId,
        options?.startMinute ?? null,
        options?.endMinute ?? null,
        units,
        status,
      ]
    );
    return;
  }

  await db.runAsync(
    `INSERT INTO DailyExceptions (date, period_num, class_id, subject_id, start_minute, end_minute, units, status)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?)
     ON CONFLICT(date, period_num, subject_id) WHERE class_id IS NULL DO UPDATE SET
       status = excluded.status,
       units = excluded.units;`,
    [
      date,
      periodNum,
      subjectId,
      options?.startMinute ?? null,
      options?.endMinute ?? null,
      units,
      status,
    ]
  );
}

export async function removeException(
  db: SQLiteDatabase,
  date: string,
  periodNum: number,
  subjectId: number,
  classId?: string | null
): Promise<void> {
  if (classId) {
    await db.runAsync(
      `DELETE FROM DailyExceptions
       WHERE date = ? AND (class_id = ? OR (class_id IS NULL AND period_num = ? AND subject_id = ?));`,
      [date, classId, periodNum, subjectId]
    );
    return;
  }
  await db.runAsync(
    'DELETE FROM DailyExceptions WHERE date = ? AND period_num = ? AND subject_id = ?;',
    [date, periodNum, subjectId]
  );
}

export async function getExceptionsBetween(
  db: SQLiteDatabase,
  startDate: string,
  endDate: string
): Promise<DailyException[]> {
  return db.getAllAsync<DailyException>(
    'SELECT * FROM DailyExceptions WHERE date >= ? AND date <= ? ORDER BY date;',
    [startDate, endDate]
  );
}

// ============================================================
// Reset
// ============================================================

export async function resetAllData(db: SQLiteDatabase): Promise<void> {
  await db.withTransactionAsync(async () => {
    await db.execAsync(`
      DELETE FROM ManualAdjustments;
      DELETE FROM DailyExceptions;
      DELETE FROM TimetableSlots;
      DELETE FROM SubjectAliases;
      DELETE FROM Subjects;
      DELETE FROM PeriodTimings;
      DELETE FROM ExamPeriods;
      UPDATE UserPreferences SET calculation_mode = 'aggregate', semester_start = '', semester_end = '', exam_start = NULL, exam_end = NULL, onboarding_complete = 0 WHERE id = 1;
    `);
  });
}

// ============================================================
// Exam Periods
// ============================================================

export async function getExamPeriods(db: SQLiteDatabase): Promise<ExamPeriod[]> {
  return db.getAllAsync<ExamPeriod>('SELECT * FROM ExamPeriods ORDER BY start_date;');
}

export async function addExamPeriod(
  db: SQLiteDatabase,
  name: string,
  startDate: string,
  endDate: string
): Promise<void> {
  await db.runAsync(
    'INSERT INTO ExamPeriods (name, start_date, end_date) VALUES (?, ?, ?);',
    [name, startDate, endDate]
  );
}

export async function deleteExamPeriod(db: SQLiteDatabase, id: number): Promise<void> {
  await db.runAsync('DELETE FROM ExamPeriods WHERE id = ?;', [id]);
}
