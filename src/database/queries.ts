/**
 * The 75 Project — Database Query Functions
 * All CRUD operations using expo-sqlite async API
 */

import type { SQLiteDatabase } from 'expo-sqlite';
import type { ValidatedTimetableData } from '@/utils/jsonValidator';
import { formatDate, getPreviousDateStr } from '@/utils/dateHelpers';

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
  period_num: number;
  start_time: string;
  end_time: string;
}

export interface Subject {
  id: number;
  name: string;
  type: 'theory' | 'lab';
  manual_held_offset: number;
  manual_attended_offset: number;
}

export interface TimetableSlot {
  id: number;
  day_of_week: string;
  period_num: number;
  end_period_num: number | null;
  subject_id: number;
  effective_from: string | null;
  effective_to: string | null;
}

export type SlotConflictResolution = 'fail' | 'replace_prospective' | 'replace_retrospective';

export interface TimetableConflict {
  day: string;
  periodNum: number;
  existingSlotId: number;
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
    public readonly existingSubjectName: string
  ) {
    super(`${day} Period ${periodNum} is already assigned to ${existingSubjectName}.`);
    this.name = 'SlotConflictError';
  }
}

export interface TimetableSlotWithSubject extends TimetableSlot {
  subject_name: string;
  subject_type: string;
  start_time?: string;
  end_time?: string;
}

export interface DailyException {
  id: number;
  date: string;
  period_num: number;
  subject_id: number;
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
  note?: string;
}

// ============================================================
// Preferences
// ============================================================

export async function getPreferences(db: SQLiteDatabase): Promise<UserPreferences> {
  const result = await db.getFirstAsync<UserPreferences>(
    'SELECT * FROM UserPreferences WHERE id = 1;'
  );
  return result ?? {
    id: 1,
    calculation_mode: 'aggregate',
    semester_start: '',
    semester_end: '',
    exam_start: null,
    exam_end: null,
    onboarding_complete: 0,
  };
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

export async function setSemesterStart(
  db: SQLiteDatabase,
  date: string
): Promise<void> {
  await db.runAsync(
    'UPDATE UserPreferences SET semester_start = ? WHERE id = 1;',
    [date]
  );
}

export async function setSemesterEnd(
  db: SQLiteDatabase,
  date: string
): Promise<void> {
  await db.runAsync(
    'UPDATE UserPreferences SET semester_end = ? WHERE id = 1;',
    [date]
  );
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
  await db.runAsync(
    'UPDATE UserPreferences SET onboarding_complete = 1 WHERE id = 1;'
  );
}

// ============================================================
// Period Timings
// ============================================================

export async function getAllPeriodTimings(db: SQLiteDatabase): Promise<PeriodTiming[]> {
  return db.getAllAsync<PeriodTiming>(
    'SELECT * FROM PeriodTimings ORDER BY period_num ASC;'
  );
}

export async function setPeriodTiming(
  db: SQLiteDatabase,
  periodNum: number,
  startTime: string,
  endTime: string
): Promise<void> {
  await db.runAsync(
    `INSERT INTO PeriodTimings (period_num, start_time, end_time)
     VALUES (?, ?, ?)
     ON CONFLICT(period_num) DO UPDATE SET start_time = excluded.start_time, end_time = excluded.end_time;`,
    [periodNum, startTime, endTime]
  );
}

export async function bulkInsertPeriodTimings(
  db: SQLiteDatabase,
  timings: { period_num: number; start_time: string; end_time: string }[]
): Promise<void> {
  for (const t of timings) {
    await setPeriodTiming(db, t.period_num, t.start_time, t.end_time);
  }
}

// ============================================================
// Subjects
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
    [name, type]
  );
  return result.lastInsertRowId;
}

export async function renameSubject(
  db: SQLiteDatabase,
  id: number,
  newName: string
): Promise<void> {
  await db.runAsync('UPDATE Subjects SET name = ? WHERE id = ?;', [newName, id]);
}

export async function deleteSubject(db: SQLiteDatabase, id: number): Promise<void> {
  // Cascade will handle TimetableSlots and DailyExceptions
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

/**
 * Records a dated manual adjustment without altering legacy undated offsets on Subjects.
 */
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

/**
 * Deletes a dated manual adjustment cleanly from ManualAdjustments.
 */
export async function deleteManualAdjustment(
  db: SQLiteDatabase,
  adjustmentId: number
): Promise<void> {
  await db.runAsync('DELETE FROM ManualAdjustments WHERE id = ?;', [adjustmentId]);
}

// ============================================================
// Timetable Slots
// ============================================================

const SLOT_WITH_SUBJECT_SELECT = `
  SELECT ts.*, s.name as subject_name, s.type as subject_type,
         pt_start.start_time as start_time,
         pt_end.end_time as end_time
  FROM TimetableSlots ts
  JOIN Subjects s ON ts.subject_id = s.id
  LEFT JOIN PeriodTimings pt_start ON ts.period_num = pt_start.period_num
  LEFT JOIN PeriodTimings pt_end ON COALESCE(ts.end_period_num, ts.period_num) = pt_end.period_num
`;

export async function getAllSlots(db: SQLiteDatabase): Promise<TimetableSlotWithSubject[]> {
  return db.getAllAsync<TimetableSlotWithSubject>(
    `${SLOT_WITH_SUBJECT_SELECT}
     ORDER BY ts.day_of_week, ts.period_num, ts.id;`
  );
}

export async function getActiveSlots(db: SQLiteDatabase): Promise<TimetableSlotWithSubject[]> {
  return db.getAllAsync<TimetableSlotWithSubject>(
    `${SLOT_WITH_SUBJECT_SELECT}
     WHERE ts.effective_to IS NULL
     ORDER BY ts.day_of_week, ts.period_num;`
  );
}

export async function getSlotsForDay(
  db: SQLiteDatabase,
  dayOfWeek: string,
  dateStr?: string
): Promise<TimetableSlotWithSubject[]> {
  if (dateStr) {
    return db.getAllAsync<TimetableSlotWithSubject>(
      `${SLOT_WITH_SUBJECT_SELECT}
       WHERE ts.day_of_week = ?
         AND (ts.effective_from IS NULL OR ts.effective_from <= ?)
         AND (ts.effective_to IS NULL OR ts.effective_to >= ?)
       ORDER BY ts.period_num;`,
      [dayOfWeek, dateStr, dateStr]
    );
  }

  return db.getAllAsync<TimetableSlotWithSubject>(
    `${SLOT_WITH_SUBJECT_SELECT}
     WHERE ts.day_of_week = ?
       AND ts.effective_to IS NULL
     ORDER BY ts.period_num;`,
    [dayOfWeek]
  );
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
  await db.runAsync('UPDATE TimetableSlots SET effective_to = ? WHERE id = ?;', [
    prevDate,
    slotId,
  ]);
}

export async function addSlot(
  db: SQLiteDatabase,
  dayOfWeek: string,
  periodNum: number,
  subjectId: number,
  options?: {
    effectiveFrom?: string | null;
    endPeriodNum?: number | null;
    onConflict?: SlotConflictResolution;
  }
): Promise<number> {
  const effectiveFrom = options?.effectiveFrom ?? null;
  const endPeriodNum = options?.endPeriodNum ?? null;
  const onConflict = options?.onConflict ?? 'fail';

  const existingActive = await db.getFirstAsync<TimetableSlotWithSubject>(
    `${SLOT_WITH_SUBJECT_SELECT}
     WHERE ts.day_of_week = ? AND ts.period_num = ? AND ts.effective_to IS NULL
     LIMIT 1;`,
    [dayOfWeek, periodNum]
  );

  if (existingActive) {
    if (existingActive.subject_id === subjectId) {
      if (endPeriodNum !== null && endPeriodNum !== existingActive.end_period_num) {
        await db.runAsync('UPDATE TimetableSlots SET end_period_num = ? WHERE id = ?;', [
          endPeriodNum,
          existingActive.id,
        ]);
      }
      return existingActive.id;
    }

    if (onConflict === 'fail') {
      throw new SlotConflictError(dayOfWeek, periodNum, existingActive.subject_name);
    }

    let newSlotId = 0;
    await db.withTransactionAsync(async () => {
      if (onConflict === 'replace_prospective') {
        const changeDate = effectiveFrom ?? formatDate(new Date());
        await closeOrDeleteSlotForProspectiveChange(db, existingActive.id, changeDate);
      } else {
        await db.runAsync('DELETE FROM TimetableSlots WHERE id = ?;', [existingActive.id]);
      }

      const result = await db.runAsync(
        `INSERT INTO TimetableSlots (day_of_week, period_num, end_period_num, subject_id, effective_from, effective_to)
         VALUES (?, ?, ?, ?, ?, NULL);`,
        [dayOfWeek, periodNum, endPeriodNum, subjectId, effectiveFrom]
      );
      newSlotId = result.lastInsertRowId;
    });
    return newSlotId;
  }

  const result = await db.runAsync(
    `INSERT INTO TimetableSlots (day_of_week, period_num, end_period_num, subject_id, effective_from, effective_to)
     VALUES (?, ?, ?, ?, ?, NULL);`,
    [dayOfWeek, periodNum, endPeriodNum, subjectId, effectiveFrom]
  );
  return result.lastInsertRowId;
}

export async function deleteSlot(db: SQLiteDatabase, id: number): Promise<void> {
  await db.runAsync('DELETE FROM TimetableSlots WHERE id = ?;', [id]);
}

export async function deleteSlotProspective(
  db: SQLiteDatabase,
  id: number,
  effectiveDate: string = formatDate(new Date())
): Promise<void> {
  await closeOrDeleteSlotForProspectiveChange(db, id, effectiveDate);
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
}

export async function bulkInsertSlots(
  db: SQLiteDatabase,
  slots: { day_of_week: string; period_num: number; subject_id: number }[]
): Promise<void> {
  await db.withTransactionAsync(async () => {
    for (const slot of slots) {
      await addSlot(db, slot.day_of_week, slot.period_num, slot.subject_id);
    }
  });
}

/**
 * Shared atomic timetable importer used by both Onboarding and Settings.
 * Validates internal payload consistency, resolves subjects case-insensitively,
 * detects period conflicts, and commits subjects and slots together idempotently.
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

  // Deduplicate exact identical slots and detect conflicting subjects inside the payload
  const dedupedByKey = new Map<
    string,
    {
      day: string;
      period_number: number;
      end_period_number: number | null;
      subject_raw: string;
      is_lab: boolean;
    }
  >();

  for (const slot of data.slots) {
    const key = `${slot.day}|${slot.period_number}`;
    const existingPayload = dedupedByKey.get(key);
    if (existingPayload) {
      if (existingPayload.subject_raw.toLowerCase() !== slot.subject_raw.toLowerCase()) {
        throw new Error(
          `Conflicting subjects for ${slot.day} Period ${slot.period_number}: "${existingPayload.subject_raw}" and "${slot.subject_raw}".`
        );
      }
      if (slot.is_lab) existingPayload.is_lab = true;
      if (
        slot.end_period_number !== undefined &&
        (existingPayload.end_period_number === null ||
          slot.end_period_number > existingPayload.end_period_number)
      ) {
        existingPayload.end_period_number = slot.end_period_number;
      }
      continue;
    }

    dedupedByKey.set(key, {
      day: slot.day,
      period_number: slot.period_number,
      end_period_number: slot.end_period_number ?? null,
      subject_raw: slot.subject_raw.trim(),
      is_lab: slot.is_lab,
    });
  }

  const normalizedSlots = Array.from(dedupedByKey.values());
  const existingSubjects = await getAllSubjects(db);
  const activeSlots = await getActiveSlots(db);

  const activeByKey = new Map<string, TimetableSlotWithSubject>();
  for (const active of activeSlots) {
    activeByKey.set(`${active.day_of_week}|${active.period_num}`, active);
  }

  const conflicts: TimetableConflict[] = [];
  for (const incoming of normalizedSlots) {
    const active = activeByKey.get(`${incoming.day}|${incoming.period_number}`);
    if (
      active &&
      active.subject_name.trim().toLowerCase() !== incoming.subject_raw.toLowerCase()
    ) {
      conflicts.push({
        day: incoming.day,
        periodNum: incoming.period_number,
        existingSlotId: active.id,
        existingSubjectId: active.subject_id,
        existingSubjectName: active.subject_name,
        incomingSubjectName: incoming.subject_raw,
      });
    }
  }

  if (conflicts.length > 0 && onConflict === 'fail') {
    return {
      importedSubjects: 0,
      addedSlots: 0,
      skippedDuplicates: 0,
      replacedSlots: 0,
      conflicts,
    };
  }

  let importedSubjects = 0;
  let addedSlots = 0;
  let skippedDuplicates = 0;
  let replacedSlots = 0;

  await db.withTransactionAsync(async () => {
    const subjectMap = new Map<string, { id: number; type: 'theory' | 'lab' }>();
    for (const s of existingSubjects) {
      subjectMap.set(s.name.trim().toLowerCase(), { id: s.id, type: s.type });
    }

    for (const slot of normalizedSlots) {
      const nameKey = slot.subject_raw.toLowerCase();
      const existingSubj = subjectMap.get(nameKey);
      if (!existingSubj) {
        const type: 'theory' | 'lab' = slot.is_lab ? 'lab' : 'theory';
        const res = await db.runAsync('INSERT INTO Subjects (name, type) VALUES (?, ?);', [
          slot.subject_raw,
          type,
        ]);
        subjectMap.set(nameKey, { id: res.lastInsertRowId, type });
        importedSubjects++;
      } else if (slot.is_lab && existingSubj.type !== 'lab') {
        await db.runAsync("UPDATE Subjects SET type = 'lab' WHERE id = ?;", [existingSubj.id]);
        existingSubj.type = 'lab';
      }
    }

    for (const slot of normalizedSlots) {
      const subjectInfo = subjectMap.get(slot.subject_raw.toLowerCase());
      if (!subjectInfo) continue;

      const existingActive = activeByKey.get(`${slot.day}|${slot.period_number}`);
      if (existingActive) {
        if (existingActive.subject_id === subjectInfo.id) {
          if (
            slot.end_period_number !== null &&
            slot.end_period_number !== existingActive.end_period_num
          ) {
            await db.runAsync('UPDATE TimetableSlots SET end_period_num = ? WHERE id = ?;', [
              slot.end_period_number,
              existingActive.id,
            ]);
          }
          skippedDuplicates++;
          continue;
        }

        if (onConflict === 'replace_prospective') {
          const changeDate = effectiveFrom ?? formatDate(new Date());
          await closeOrDeleteSlotForProspectiveChange(db, existingActive.id, changeDate);
        } else {
          await db.runAsync('DELETE FROM TimetableSlots WHERE id = ?;', [existingActive.id]);
        }
        replacedSlots++;
      }

      await db.runAsync(
        `INSERT INTO TimetableSlots (day_of_week, period_num, end_period_num, subject_id, effective_from, effective_to)
         VALUES (?, ?, ?, ?, ?, NULL);`,
        [
          slot.day,
          slot.period_number,
          slot.end_period_number,
          subjectInfo.id,
          effectiveFrom,
        ]
      );
      addedSlots++;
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
// Daily Exceptions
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
  status: 'absent' | 'cancelled'
): Promise<void> {
  await db.runAsync(
    `INSERT INTO DailyExceptions (date, period_num, subject_id, status)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(date, period_num, subject_id) DO UPDATE SET status = excluded.status;`,
    [date, periodNum, subjectId, status]
  );
}

export async function removeException(
  db: SQLiteDatabase,
  date: string,
  periodNum: number,
  subjectId: number
): Promise<void> {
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
