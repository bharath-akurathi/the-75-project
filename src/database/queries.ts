/**
 * The 75 Project — Database Query Functions
 * All CRUD operations using expo-sqlite async API
 */

import type { SQLiteDatabase } from 'expo-sqlite';
import type { ValidatedTimetableData } from '@/utils/jsonValidator';
import { formatDate, getPreviousDateStr } from '@/utils/dateHelpers';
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
  needs_resolution?: number;
}

export type SlotConflictResolution = 'fail' | 'replace_prospective' | 'replace_retrospective';

export interface TimetableConflict {
  day: string;
  periodNum: number;
  endPeriodNum: number | null;
  existingSlotId: number;
  existingPeriodNum: number;
  existingEndPeriodNum: number | null;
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

function formatPeriodSpan(start: number, end: number | null | undefined): string {
  return end != null && end > start ? `P${start}-${end}` : `P${start}`;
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
    const rows = await db.getAllAsync<TimetableSlotWithSubject>(
      `${SLOT_WITH_SUBJECT_SELECT}
       WHERE ts.day_of_week = ?
         AND (ts.effective_from IS NULL OR ts.effective_from <= ?)
         AND (ts.effective_to IS NULL OR ts.effective_to >= ?)
       ORDER BY ts.period_num, ts.id;`,
      [dayOfWeek, dateStr, dateStr]
    );
    return selectEligibleSlotsForDay(rows, dateStr);
  }

  const rows = await db.getAllAsync<TimetableSlotWithSubject>(
    `${SLOT_WITH_SUBJECT_SELECT}
     WHERE ts.day_of_week = ?
       AND ts.effective_to IS NULL
     ORDER BY ts.period_num, ts.id;`,
    [dayOfWeek]
  );
  return selectEligibleSlotsForDay(rows);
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
  // Preserve prior needs_resolution flag on historical closed rows so conflict history stays intact
  await db.runAsync('UPDATE TimetableSlots SET effective_to = ? WHERE id = ?;', [
    prevDate,
    slotId,
  ]);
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
  startPeriod: number,
  endPeriod: number | null | undefined,
  excludeSlotId?: number
): Promise<number> {
  const sameDaySlots = await db.getAllAsync<TimetableSlot>(
    'SELECT * FROM TimetableSlots WHERE day_of_week = ?;',
    [dayOfWeek]
  );

  let deletedCount = 0;
  for (const row of sameDaySlots) {
    if (excludeSlotId !== undefined && row.id === excludeSlotId) continue;
    if (doPeriodRangesOverlap(startPeriod, endPeriod, row.period_num, row.end_period_num)) {
      await db.runAsync('DELETE FROM TimetableSlots WHERE id = ?;', [row.id]);
      deletedCount++;
    }
  }
  return deletedCount;
}

async function refreshNeedsResolutionForDay(db: SQLiteDatabase, dayOfWeek: string): Promise<void> {
  const active = await db.getAllAsync<TimetableSlot>(
    'SELECT * FROM TimetableSlots WHERE day_of_week = ? AND effective_to IS NULL ORDER BY id ASC;',
    [dayOfWeek]
  );

  const overlappingIds = new Set<number>();
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      if (
        doPeriodRangesOverlap(
          active[i].period_num,
          active[i].end_period_num,
          active[j].period_num,
          active[j].end_period_num
        )
      ) {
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
    endPeriodNum?: number | null;
    onConflict?: SlotConflictResolution;
  }
): Promise<number> {
  const effectiveFrom = options?.effectiveFrom ?? null;
  const endPeriodNum =
    options?.endPeriodNum != null && options.endPeriodNum > periodNum
      ? options.endPeriodNum
      : null;
  const onConflict = options?.onConflict ?? 'fail';
  const targetEffectiveFrom = resolveTargetEffectiveFrom(effectiveFrom, onConflict);

  const allOnDay = await db.getAllAsync<TimetableSlotWithSubject>(
    `${SLOT_WITH_SUBJECT_SELECT}
     WHERE ts.day_of_week = ?
     ORDER BY ts.id ASC;`,
    [dayOfWeek]
  );

  const activeOnDay = allOnDay.filter((row) => row.effective_to === null);
  const overlappingActive = activeOnDay.filter((row) =>
    doPeriodRangesOverlap(periodNum, endPeriodNum, row.period_num, row.end_period_num)
  );
  const overlappingClosed =
    targetEffectiveFrom === null
      ? allOnDay.filter(
          (row) =>
            row.effective_to !== null &&
            doPeriodRangesOverlap(periodNum, endPeriodNum, row.period_num, row.end_period_num)
        )
      : [];

  const isExactSameSlot =
    overlappingActive.length === 1 &&
    overlappingActive[0].subject_id === subjectId &&
    overlappingActive[0].period_num === periodNum &&
    (overlappingActive[0].end_period_num ?? null) === endPeriodNum &&
    (overlappingActive[0].needs_resolution ?? 0) === 0 &&
    doesEffectiveStartCover(overlappingActive[0].effective_from, targetEffectiveFrom) &&
    overlappingClosed.length === 0;

  if (isExactSameSlot) {
    return overlappingActive[0].id;
  }

  if (
    onConflict === 'fail' &&
    (overlappingActive.length > 0 || (targetEffectiveFrom === null && overlappingClosed.length > 0))
  ) {
    const overlappingRows = [...overlappingActive, ...overlappingClosed];
    const names = Array.from(new Set(overlappingRows.map((s) => s.subject_name))).join(', ');
    throw new SlotConflictError(dayOfWeek, periodNum, names, endPeriodNum);
  }

  let newSlotId = 0;
  await db.withTransactionAsync(async () => {
    if (onConflict === 'replace_prospective') {
      const changeDate = effectiveFrom ?? formatDate(new Date());
      for (const existing of overlappingActive) {
        await closeOrDeleteSlotForProspectiveChange(db, existing.id, changeDate);
      }
      await refreshNeedsResolutionForDay(db, dayOfWeek);
      const result = await db.runAsync(
        `INSERT INTO TimetableSlots (day_of_week, period_num, end_period_num, subject_id, effective_from, effective_to, needs_resolution)
         VALUES (?, ?, ?, ?, ?, NULL, 0);`,
        [dayOfWeek, periodNum, endPeriodNum, subjectId, changeDate]
      );
      newSlotId = result.lastInsertRowId;
    } else if (onConflict === 'replace_retrospective') {
      await deleteOverlappingSlotsForWholeSemester(db, dayOfWeek, periodNum, endPeriodNum);
      await refreshNeedsResolutionForDay(db, dayOfWeek);
      const result = await db.runAsync(
        `INSERT INTO TimetableSlots (day_of_week, period_num, end_period_num, subject_id, effective_from, effective_to, needs_resolution)
         VALUES (?, ?, ?, ?, NULL, NULL, 0);`,
        [dayOfWeek, periodNum, endPeriodNum, subjectId]
      );
      newSlotId = result.lastInsertRowId;
    } else {
      const result = await db.runAsync(
        `INSERT INTO TimetableSlots (day_of_week, period_num, end_period_num, subject_id, effective_from, effective_to, needs_resolution)
         VALUES (?, ?, ?, ?, ?, NULL, 0);`,
        [dayOfWeek, periodNum, endPeriodNum, subjectId, effectiveFrom]
      );
      newSlotId = result.lastInsertRowId;
    }
  });

  return newSlotId;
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
    if ((target.needs_resolution ?? 0) === 1) {
      await db.runAsync('DELETE FROM TimetableSlots WHERE id = ?;', [target.id]);
    } else {
      await deleteOverlappingSlotsForWholeSemester(
        db,
        target.day_of_week,
        target.period_num,
        target.end_period_num
      );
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
    if (mode === 'retrospective') {
      await deleteOverlappingSlotsForWholeSemester(
        db,
        keepSlot.day_of_week,
        keepSlot.period_num,
        keepSlot.end_period_num,
        keepSlot.id
      );
      await db.runAsync(
        'UPDATE TimetableSlots SET effective_from = NULL, effective_to = NULL, needs_resolution = 0 WHERE id = ?;',
        [keepSlot.id]
      );
    } else {
      const sameDayActive = await db.getAllAsync<TimetableSlot>(
        'SELECT * FROM TimetableSlots WHERE day_of_week = ? AND effective_to IS NULL;',
        [keepSlot.day_of_week]
      );
      const prevDate = getPreviousDateStr(effectiveDate);
      let hasHistoricalOverlap = false;

      for (const row of sameDayActive) {
        if (row.id === keepSlot.id) continue;
        if (
          doPeriodRangesOverlap(
            keepSlot.period_num,
            keepSlot.end_period_num,
            row.period_num,
            row.end_period_num
          )
        ) {
          if (row.effective_from && row.effective_from >= effectiveDate) {
            await db.runAsync('DELETE FROM TimetableSlots WHERE id = ?;', [row.id]);
          } else {
            hasHistoricalOverlap = true;
            await db.runAsync(
              'UPDATE TimetableSlots SET effective_to = ?, needs_resolution = 1 WHERE id = ?;',
              [prevDate, row.id]
            );
          }
        }
      }

      const keepHadPreEffectiveHistory =
        !keepSlot.effective_from || keepSlot.effective_from < effectiveDate;

      if (hasHistoricalOverlap && keepHadPreEffectiveHistory) {
        // Split keepSlot at effectiveDate so historical conflict membership stays visible and intact
        await db.runAsync(
          `INSERT INTO TimetableSlots (day_of_week, period_num, end_period_num, subject_id, effective_from, effective_to, needs_resolution)
           VALUES (?, ?, ?, ?, ?, ?, 1);`,
          [
            keepSlot.day_of_week,
            keepSlot.period_num,
            keepSlot.end_period_num,
            keepSlot.subject_id,
            keepSlot.effective_from,
            prevDate,
          ]
        );
        await db.runAsync(
          'UPDATE TimetableSlots SET effective_from = ?, effective_to = NULL, needs_resolution = 0 WHERE id = ?;',
          [effectiveDate, keepSlot.id]
        );
      } else {
        await db.runAsync('UPDATE TimetableSlots SET needs_resolution = 0 WHERE id = ?;', [
          keepSlot.id,
        ]);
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
 * Validates internal payload period-range consistency, resolves subjects case-insensitively,
 * detects overlapping period ranges against existing slots, reconciles historical versions
 * on whole-semester replacements, and commits subjects and slots together idempotently.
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

  interface NormalizedImportSlot {
    day: string;
    period_number: number;
    end_period_number: number | null;
    subject_raw: string;
    is_lab: boolean;
  }

  const normalizedSlots: NormalizedImportSlot[] = [];

  for (const rawSlot of data.slots) {
    const startP = rawSlot.period_number;
    const endP =
      rawSlot.end_period_number != null && rawSlot.end_period_number > startP
        ? rawSlot.end_period_number
        : null;
    const trimmedName = rawSlot.subject_raw.trim();

    const exactDuplicate = normalizedSlots.find(
      (s) =>
        s.day === rawSlot.day &&
        s.period_number === startP &&
        s.end_period_number === endP &&
        s.subject_raw.toLowerCase() === trimmedName.toLowerCase()
    );
    if (exactDuplicate) {
      if (rawSlot.is_lab) exactDuplicate.is_lab = true;
      continue;
    }

    const overlappingPayload = normalizedSlots.find(
      (s) =>
        s.day === rawSlot.day &&
        doPeriodRangesOverlap(startP, endP, s.period_number, s.end_period_number)
    );
    if (overlappingPayload) {
      throw new Error(
        `Conflicting overlapping slots on ${rawSlot.day}: "${overlappingPayload.subject_raw}" (${formatPeriodSpan(overlappingPayload.period_number, overlappingPayload.end_period_number)}) and "${trimmedName}" (${formatPeriodSpan(startP, endP)}).`
      );
    }

    normalizedSlots.push({
      day: rawSlot.day,
      period_number: startP,
      end_period_number: endP,
      subject_raw: trimmedName,
      is_lab: rawSlot.is_lab,
    });
  }

  const existingSubjects = await getAllSubjects(db);
  const targetEffectiveFrom = resolveTargetEffectiveFrom(effectiveFrom, onConflict);
  const checkHistoricalClosed = targetEffectiveFrom === null;
  const activeSlots = await getActiveSlots(db);
  const allSlots = checkHistoricalClosed ? await getAllSlots(db) : [];

  const conflicts: TimetableConflict[] = [];
  for (const incoming of normalizedSlots) {
    const overlappingActive = activeSlots.filter(
      (active) =>
        active.day_of_week === incoming.day &&
        doPeriodRangesOverlap(
          incoming.period_number,
          incoming.end_period_number,
          active.period_num,
          active.end_period_num
        )
    );
    const overlappingClosed = checkHistoricalClosed
      ? allSlots.filter(
          (row) =>
            row.effective_to !== null &&
            row.day_of_week === incoming.day &&
            doPeriodRangesOverlap(
              incoming.period_number,
              incoming.end_period_number,
              row.period_num,
              row.end_period_num
            )
        )
      : [];

    const isExactIdempotentMatch =
      overlappingActive.length === 1 &&
      (overlappingActive[0].needs_resolution ?? 0) === 0 &&
      overlappingActive[0].subject_name.trim().toLowerCase() ===
        incoming.subject_raw.toLowerCase() &&
      overlappingActive[0].period_num === incoming.period_number &&
      (overlappingActive[0].end_period_num ?? null) === incoming.end_period_number &&
      doesEffectiveStartCover(overlappingActive[0].effective_from, targetEffectiveFrom) &&
      overlappingClosed.length === 0;

    if (isExactIdempotentMatch) {
      continue;
    }

    const overlappingForReport =
      overlappingActive.length > 0 ? overlappingActive : overlappingClosed;
    if (overlappingForReport.length > 0) {
      for (const existing of overlappingActive) {
        conflicts.push({
          day: incoming.day,
          periodNum: incoming.period_number,
          endPeriodNum: incoming.end_period_number,
          existingSlotId: existing.id,
          existingPeriodNum: existing.period_num,
          existingEndPeriodNum: existing.end_period_num,
          existingSubjectId: existing.subject_id,
          existingSubjectName: existing.subject_name,
          incomingSubjectName: incoming.subject_raw,
        });
      }
      if (overlappingActive.length === 0 || targetEffectiveFrom === null) {
        for (const existing of overlappingClosed) {
          conflicts.push({
            day: incoming.day,
            periodNum: incoming.period_number,
            endPeriodNum: incoming.end_period_number,
            existingSlotId: existing.id,
            existingPeriodNum: existing.period_num,
            existingEndPeriodNum: existing.end_period_num,
            existingSubjectId: existing.subject_id,
            existingSubjectName: existing.subject_name,
            incomingSubjectName: incoming.subject_raw,
          });
        }
      }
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

    const touchedDays = new Set<string>();

    for (const slot of normalizedSlots) {
      const subjectInfo = subjectMap.get(slot.subject_raw.toLowerCase());
      if (!subjectInfo) continue;

      const currentOnDay = await db.getAllAsync<TimetableSlot>(
        'SELECT * FROM TimetableSlots WHERE day_of_week = ? ORDER BY id ASC;',
        [slot.day]
      );
      const overlappingActive = currentOnDay.filter(
        (row) =>
          row.effective_to === null &&
          doPeriodRangesOverlap(
            slot.period_number,
            slot.end_period_number,
            row.period_num,
            row.end_period_num
          )
      );
      const overlappingClosed = checkHistoricalClosed
        ? currentOnDay.filter(
            (row) =>
              row.effective_to !== null &&
              doPeriodRangesOverlap(
                slot.period_number,
                slot.end_period_number,
                row.period_num,
                row.end_period_num
              )
          )
        : [];

      const isExactIdempotentMatch =
        overlappingActive.length === 1 &&
        (overlappingActive[0].needs_resolution ?? 0) === 0 &&
        overlappingActive[0].subject_id === subjectInfo.id &&
        overlappingActive[0].period_num === slot.period_number &&
        (overlappingActive[0].end_period_num ?? null) === slot.end_period_number &&
        doesEffectiveStartCover(overlappingActive[0].effective_from, targetEffectiveFrom) &&
        overlappingClosed.length === 0;

      if (isExactIdempotentMatch) {
        skippedDuplicates++;
        continue;
      }

      if (onConflict === 'replace_retrospective') {
        const deleted = await deleteOverlappingSlotsForWholeSemester(
          db,
          slot.day,
          slot.period_number,
          slot.end_period_number
        );
        if (deleted > 0) replacedSlots += deleted;
        await db.runAsync(
          `INSERT INTO TimetableSlots (day_of_week, period_num, end_period_num, subject_id, effective_from, effective_to, needs_resolution)
           VALUES (?, ?, ?, ?, NULL, NULL, 0);`,
          [slot.day, slot.period_number, slot.end_period_number, subjectInfo.id]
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
          `INSERT INTO TimetableSlots (day_of_week, period_num, end_period_num, subject_id, effective_from, effective_to, needs_resolution)
           VALUES (?, ?, ?, ?, ?, NULL, 0);`,
          [
            slot.day,
            slot.period_number,
            slot.end_period_number,
            subjectInfo.id,
            overlappingActive.length > 0 && onConflict === 'replace_prospective'
              ? changeDate
              : effectiveFrom,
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
