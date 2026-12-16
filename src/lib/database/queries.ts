import type { SQLiteDatabase } from 'expo-sqlite';
import type { ValidatedTimetableData } from '@/utils/jsonValidator';
import {
  formatDate,
  getEffectiveEndDateStr,
  getPreviousDateStr,
  parseDate,
} from '@/utils/dateHelpers';
import { generateUuid } from '../utils/uuid';
import { selectEligibleSlotsForDay } from './slotEligibility';
import { emitAppReset } from './resetSignal';

// ============================================================
// Types (V3 UUID schema + local-first schedule extensions)
// ============================================================

export interface UserPreferences {
  id: string; // student.id
  calculation_mode: 'aggregate' | 'per_subject';
  semester_start: string;
  semester_end: string;
  exam_start: string | null;
  exam_end: string | null;
  onboarding_complete: number;
}

export interface PeriodTiming {
  id: string;
  period_num: number;
  start_time: string;
  end_time: string;
}

export interface Subject {
  id: string;
  name: string;
  type: 'theory' | 'lab';
  manual_held_offset: number;
  manual_attended_offset: number;
  is_optional?: number;
  min_attendance_override?: number | null;
}

export interface TimetableSlot {
  id: string;
  day_of_week: string;
  period_num: number;
  end_period_num: number | null;
  subject_id: string;
  effective_from: string | null;
  effective_to: string | null;
  needs_resolution?: number;
  period_span?: number;
  is_lab?: number;
  room?: string | null;
  batch?: string | null;
}

export type SlotConflictResolution = 'fail' | 'replace_prospective' | 'replace_retrospective';

export interface TimetableConflict {
  day: string;
  periodNum: number;
  endPeriodNum: number | null;
  existingSlotId: string;
  existingPeriodNum: number;
  existingEndPeriodNum: number | null;
  existingSubjectId: string;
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
  is_extra?: boolean;
}

export interface DailyException {
  id: string;
  date: string;
  period_num: number;
  subject_id: string;
  status: 'present' | 'absent' | 'cancelled';
}

export interface ExtraClassRecord {
  id: string;
  date: string;
  period_num: number;
  subject_id: string;
  subject_name: string;
  subject_type: string;
}

export interface ExamPeriod {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  type?: 'exam' | 'holiday' | 'working';
}

export type ManualAdjustmentActionType =
  | 'add_held_attended'
  | 'add_held_absent'
  | 'remove_held_attended'
  | 'remove_held_absent'
  | 'add_attended'
  | 'remove_attended';

export interface ManualAdjustment {
  id: string;
  subject_id: string;
  date: string;
  held_delta: number;
  attended_delta: number;
  action_type: ManualAdjustmentActionType;
  note: string | null;
}

export interface AddManualAdjustmentInput {
  subjectId: string;
  date: string;
  heldDelta: number;
  attendedDelta: number;
  actionType: ManualAdjustmentActionType;
  note?: string;
}

const DEFAULT_AGGREGATE_PROFILE_ID = 'd6b412b1-6a27-4a0b-9df2-51a8bc2e9d29';
const DEFAULT_PER_SUBJECT_PROFILE_ID = 'c8d48e1a-9f44-4b95-a226-7bc2b8813a34';

// ============================================================
// Utilities & Active Context
// ============================================================

async function enqueueSync(
  db: SQLiteDatabase,
  studentId: string,
  entityType: string,
  operation: 'insert' | 'update' | 'delete',
  payload: unknown
): Promise<void> {
  const syncId = generateUuid();
  await db.runAsync(
    `INSERT INTO pending_sync (id, student_id, entity_type, operation, payload, sync_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'pending', datetime('now'), datetime('now'));`,
    [syncId, studentId, entityType, operation, JSON.stringify(payload)]
  );
}

export async function getActiveStudentId(db: SQLiteDatabase): Promise<string | null> {
  const result = await db.getFirstAsync<{ id: string }>(
    'SELECT id FROM students ORDER BY created_at DESC LIMIT 1;'
  );
  return result?.id ?? null;
}

export async function getActiveSemesterId(
  db: SQLiteDatabase,
  studentId: string
): Promise<string | null> {
  const result = await db.getFirstAsync<{ id: string }>(
    'SELECT id FROM semesters WHERE student_id = ? AND is_active = 1 ORDER BY created_at DESC LIMIT 1;',
    [studentId]
  );
  return result?.id ?? null;
}

export async function getActiveStudentAndSemester(
  db: SQLiteDatabase
): Promise<{ studentId: string; semesterId: string } | null> {
  const studentId = await getActiveStudentId(db);
  if (!studentId) return null;
  const semesterId = await getActiveSemesterId(db, studentId);
  if (!semesterId) return null;
  return { studentId, semesterId };
}

async function ensureActiveStudent(
  db: SQLiteDatabase,
  mode: 'aggregate' | 'per_subject' = 'aggregate'
): Promise<string> {
  const existingId = await getActiveStudentId(db);
  if (existingId) return existingId;

  const studentId = generateUuid();
  const localUserId = generateUuid();
  const profileId =
    mode === 'per_subject' ? DEFAULT_PER_SUBJECT_PROFILE_ID : DEFAULT_AGGREGATE_PROFILE_ID;
  const now = new Date().toISOString();

  await db.runAsync(
    `INSERT INTO students (id, local_user_id, year, program_type, branch, regulation_profile_id, created_at, updated_at)
     VALUES (?, ?, 1, 'btech', 'CSE', ?, ?, ?);`,
    [studentId, localUserId, profileId, now, now]
  );
  await enqueueSync(db, studentId, 'students', 'insert', {
    id: studentId,
    local_user_id: localUserId,
    year: 1,
    program_type: 'btech',
    branch: 'CSE',
    regulation_profile_id: profileId,
    created_at: now,
    updated_at: now,
  });

  return studentId;
}

async function ensureActiveContext(
  db: SQLiteDatabase
): Promise<{ studentId: string; semesterId: string }> {
  const studentId = await ensureActiveStudent(db);
  let semesterId = await getActiveSemesterId(db, studentId);
  if (!semesterId) {
    semesterId = generateUuid();
    const todayStr = formatDate(new Date());
    const now = new Date().toISOString();
    await db.runAsync(
      `INSERT INTO semesters (id, student_id, semester_number, start_date, end_date, is_active, regulation_profile_id, created_at, updated_at)
       SELECT ?, ?, 1, ?, '', 1, regulation_profile_id, ?, ?
       FROM students WHERE id = ?;`,
      [semesterId, studentId, todayStr, now, now, studentId]
    );
    await enqueueSync(db, studentId, 'semesters', 'insert', {
      id: semesterId,
      student_id: studentId,
      semester_number: 1,
      start_date: todayStr,
      end_date: todayStr,
      is_active: 1,
    });
  }
  return { studentId, semesterId };
}

// ============================================================
// Layout / Init Queries
// ============================================================

export async function checkOnboardingComplete(
  db: SQLiteDatabase,
  _localUserId: string | null = null,
  _authUid: string | undefined = undefined
): Promise<boolean> {
  const studentId = await getActiveStudentId(db);
  if (!studentId) return false;

  const student = await db.getFirstAsync<{ current_semester_id: string | null }>(
    'SELECT current_semester_id FROM students WHERE id = ?;',
    [studentId]
  );
  return Boolean(student?.current_semester_id);
}

// ============================================================
// Preferences
// ============================================================

export async function getPreferences(db: SQLiteDatabase): Promise<UserPreferences> {
  const studentId = await getActiveStudentId(db);
  if (!studentId) {
    return {
      id: '',
      calculation_mode: 'aggregate',
      semester_start: '',
      semester_end: '',
      exam_start: null,
      exam_end: null,
      onboarding_complete: 0,
    };
  }

  const student = await db.getFirstAsync<{
    id: string;
    current_semester_id: string | null;
    mode: 'aggregate' | 'per_subject';
  }>(
    `SELECT s.id, s.current_semester_id, rp.mode
     FROM students s
     LEFT JOIN regulation_profiles rp ON s.regulation_profile_id = rp.id
     WHERE s.id = ?;`,
    [studentId]
  );

  const semester = await db.getFirstAsync<{
    start_date: string;
    end_date: string;
    exam_start_date: string | null;
    exam_end_date: string | null;
  }>(
    `SELECT start_date, end_date, exam_start_date, exam_end_date
     FROM semesters
     WHERE student_id = ? AND is_active = 1
     ORDER BY created_at DESC LIMIT 1;`,
    [studentId]
  );

  return {
    id: studentId,
    calculation_mode: student?.mode === 'per_subject' ? 'per_subject' : 'aggregate',
    semester_start: semester?.start_date || '',
    semester_end: semester?.end_date || '',
    exam_start: semester?.exam_start_date || null,
    exam_end: semester?.exam_end_date || null,
    onboarding_complete: student?.current_semester_id ? 1 : 0,
  };
}

export async function setCalculationMode(
  db: SQLiteDatabase,
  mode: 'aggregate' | 'per_subject'
): Promise<void> {
  const profileId =
    mode === 'aggregate' ? DEFAULT_AGGREGATE_PROFILE_ID : DEFAULT_PER_SUBJECT_PROFILE_ID;

  const existingId = await getActiveStudentId(db);
  if (!existingId) {
    await ensureActiveStudent(db, mode);
    return;
  }

  const now = new Date().toISOString();
  await db.runAsync(
    `UPDATE students SET regulation_profile_id = ?, updated_at = ? WHERE id = ?;`,
    [profileId, now, existingId]
  );
  await db.runAsync(
    `UPDATE semesters SET regulation_profile_id = ?, updated_at = ? WHERE student_id = ? AND is_active = 1;`,
    [profileId, now, existingId]
  );
  await enqueueSync(db, existingId, 'students', 'update', {
    id: existingId,
    regulation_profile_id: profileId,
    updated_at: now,
  });
}

export async function setSemesterStart(db: SQLiteDatabase, date: string): Promise<void> {
  const studentId = await ensureActiveStudent(db);
  const semId = await getActiveSemesterId(db, studentId);
  const now = new Date().toISOString();

  if (semId) {
    await db.runAsync(
      `UPDATE semesters SET start_date = ?, updated_at = ? WHERE id = ?;`,
      [date, now, semId]
    );
    await enqueueSync(db, studentId, 'semesters', 'update', {
      id: semId,
      start_date: date,
      updated_at: now,
    });
  } else {
    const newSemId = generateUuid();
    await db.runAsync(
      `INSERT INTO semesters (id, student_id, semester_number, start_date, end_date, is_active, regulation_profile_id, created_at, updated_at)
       SELECT ?, ?, 1, ?, '', 1, regulation_profile_id, ?, ?
       FROM students WHERE id = ?;`,
      [newSemId, studentId, date, now, now, studentId]
    );
    await enqueueSync(db, studentId, 'semesters', 'insert', {
      id: newSemId,
      student_id: studentId,
      semester_number: 1,
      start_date: date,
      end_date: date,
      is_active: 1,
    });
  }
}

export async function setSemesterEnd(db: SQLiteDatabase, date: string): Promise<void> {
  const studentId = await ensureActiveStudent(db);
  const semId = await getActiveSemesterId(db, studentId);
  const now = new Date().toISOString();

  if (semId) {
    await db.runAsync(
      `UPDATE semesters SET end_date = ?, updated_at = ? WHERE id = ?;`,
      [date, now, semId]
    );
    await enqueueSync(db, studentId, 'semesters', 'update', {
      id: semId,
      end_date: date,
      updated_at: now,
    });
  } else {
    const newSemId = generateUuid();
    await db.runAsync(
      `INSERT INTO semesters (id, student_id, semester_number, start_date, end_date, is_active, regulation_profile_id, created_at, updated_at)
       SELECT ?, ?, 1, '', ?, 1, regulation_profile_id, ?, ?
       FROM students WHERE id = ?;`,
      [newSemId, studentId, date, now, now, studentId]
    );
  }
}

export async function setExamDates(
  db: SQLiteDatabase,
  start: string | null,
  end: string | null
): Promise<void> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return;
  const now = new Date().toISOString();
  await db.runAsync(
    `UPDATE semesters SET exam_start_date = ?, exam_end_date = ?, updated_at = ? WHERE id = ?;`,
    [start, end, now, ctx.semesterId]
  );
  await enqueueSync(db, ctx.studentId, 'semesters', 'update', {
    id: ctx.semesterId,
    exam_start_date: start,
    exam_end_date: end,
    updated_at: now,
  });
}

export async function setOnboardingComplete(db: SQLiteDatabase): Promise<void> {
  const { studentId, semesterId } = await ensureActiveContext(db);
  const now = new Date().toISOString();
  await db.runAsync(
    `UPDATE students SET current_semester_id = ?, updated_at = ? WHERE id = ?;`,
    [semesterId, now, studentId]
  );
  await enqueueSync(db, studentId, 'students', 'update', {
    id: studentId,
    current_semester_id: semesterId,
    updated_at: now,
  });
}

// ============================================================
// Period Timings
// ============================================================

export async function getAllPeriodTimings(db: SQLiteDatabase): Promise<PeriodTiming[]> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return [];
  return db.getAllAsync<PeriodTiming>(
    `SELECT id, period_num, start_time, end_time
     FROM period_timings
     WHERE student_id = ? AND semester_id = ?
     ORDER BY period_num ASC;`,
    [ctx.studentId, ctx.semesterId]
  );
}

export async function setPeriodTiming(
  db: SQLiteDatabase,
  periodNum: number,
  startTime: string,
  endTime: string
): Promise<void> {
  const { studentId, semesterId } = await ensureActiveContext(db);
  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO period_timings (id, student_id, semester_id, period_num, start_time, end_time, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(student_id, semester_id, period_num)
     DO UPDATE SET start_time = excluded.start_time, end_time = excluded.end_time, updated_at = excluded.updated_at;`,
    [generateUuid(), studentId, semesterId, periodNum, startTime, endTime, now, now]
  );
}

export async function bulkInsertPeriodTimings(
  db: SQLiteDatabase,
  timings: { period_num: number; start_time: string; end_time: string }[]
): Promise<void> {
  const { studentId, semesterId } = await ensureActiveContext(db);
  const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      'DELETE FROM period_timings WHERE student_id = ? AND semester_id = ?;',
      [studentId, semesterId]
    );
    for (const t of timings) {
      await db.runAsync(
        `INSERT INTO period_timings (id, student_id, semester_id, period_num, start_time, end_time, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
        [generateUuid(), studentId, semesterId, t.period_num, t.start_time, t.end_time, now, now]
      );
    }
  });
}

// ============================================================
// Subjects
// ============================================================

export async function getAllSubjects(db: SQLiteDatabase): Promise<Subject[]> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return [];

  const rows = await db.getAllAsync<{
    id: string;
    name: string;
    type: string;
    is_lab: number;
    is_optional: number;
    min_attendance_override: number | null;
    manual_held_offset: number | null;
    manual_attended_offset: number | null;
  }>(
    `SELECT id, name, type, is_lab, is_optional, min_attendance_override, manual_held_offset, manual_attended_offset
     FROM subjects
     WHERE student_id = ? AND semester_id = ?
     ORDER BY name ASC;`,
    [ctx.studentId, ctx.semesterId]
  );

  return rows.map((s) => ({
    id: s.id,
    name: s.name,
    type: s.is_lab === 1 || s.type === 'lab' ? 'lab' : 'theory',
    manual_held_offset: s.manual_held_offset ?? 0,
    manual_attended_offset: s.manual_attended_offset ?? 0,
    is_optional: s.is_optional ?? 0,
    min_attendance_override: s.min_attendance_override ?? null,
  }));
}

export async function addSubject(
  db: SQLiteDatabase,
  name: string,
  type: 'theory' | 'lab' = 'theory'
): Promise<string> {
  const { studentId, semesterId } = await ensureActiveContext(db);
  const trimmedName = name.trim();
  const newId = generateUuid();
  const isLab = type === 'lab' ? 1 : 0;
  const now = new Date().toISOString();

  await db.runAsync(
    `INSERT INTO subjects (id, student_id, semester_id, name, type, is_lab, manual_held_offset, manual_attended_offset, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?);`,
    [newId, studentId, semesterId, trimmedName, type, isLab, now, now]
  );

  await enqueueSync(db, studentId, 'subjects', 'insert', {
    id: newId,
    student_id: studentId,
    semester_id: semesterId,
    name: trimmedName,
    type: 'ug',
    is_lab: isLab === 1,
    created_at: now,
    updated_at: now,
  });

  return newId;
}

export async function renameSubject(
  db: SQLiteDatabase,
  id: string,
  newName: string
): Promise<void> {
  const studentId = await getActiveStudentId(db);
  const now = new Date().toISOString();
  const trimmed = newName.trim();
  await db.runAsync(`UPDATE subjects SET name = ?, updated_at = ? WHERE id = ?;`, [
    trimmed,
    now,
    id,
  ]);
  if (studentId) {
    await enqueueSync(db, studentId, 'subjects', 'update', {
      id,
      name: trimmed,
      updated_at: now,
    });
  }
}

export async function deleteSubject(db: SQLiteDatabase, id: string): Promise<void> {
  const studentId = await getActiveStudentId(db);
  await db.runAsync('DELETE FROM subjects WHERE id = ?;', [id]);
  if (studentId) {
    await enqueueSync(db, studentId, 'subjects', 'delete', { id });
  }
}

export async function updateSubjectOffsets(
  db: SQLiteDatabase,
  id: string,
  heldOffset: number,
  attendedOffset: number
): Promise<void> {
  const now = new Date().toISOString();
  await db.runAsync(
    `UPDATE subjects
     SET manual_held_offset = ?, manual_attended_offset = ?, updated_at = ?
     WHERE id = ?;`,
    [heldOffset, attendedOffset, now, id]
  );
}

// ============================================================
// Dated Manual Adjustments
// ============================================================

export async function getManualAdjustments(
  db: SQLiteDatabase,
  subjectId?: string
): Promise<ManualAdjustment[]> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return [];

  if (subjectId !== undefined) {
    return db.getAllAsync<ManualAdjustment>(
      `SELECT id, subject_id, date, held_delta, attended_delta, action_type, note
       FROM manual_adjustments
       WHERE student_id = ? AND semester_id = ? AND subject_id = ?
       ORDER BY date DESC, created_at DESC, id DESC;`,
      [ctx.studentId, ctx.semesterId, subjectId]
    );
  }

  return db.getAllAsync<ManualAdjustment>(
    `SELECT id, subject_id, date, held_delta, attended_delta, action_type, note
     FROM manual_adjustments
     WHERE student_id = ? AND semester_id = ?
     ORDER BY date DESC, created_at DESC, id DESC;`,
    [ctx.studentId, ctx.semesterId]
  );
}

export async function addManualAdjustment(
  db: SQLiteDatabase,
  input: AddManualAdjustmentInput
): Promise<string> {
  const { studentId, semesterId } = await ensureActiveContext(db);
  const id = generateUuid();
  const trimmedNote = input.note?.trim() || null;
  const now = new Date().toISOString();

  await db.runAsync(
    `INSERT INTO manual_adjustments (
       id, student_id, semester_id, subject_id, date, held_delta, attended_delta, action_type, note, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    [
      id,
      studentId,
      semesterId,
      input.subjectId,
      input.date,
      input.heldDelta,
      input.attendedDelta,
      input.actionType,
      trimmedNote,
      now,
    ]
  );

  return id;
}

export async function deleteManualAdjustment(
  db: SQLiteDatabase,
  adjustmentId: string
): Promise<void> {
  await db.runAsync('DELETE FROM manual_adjustments WHERE id = ?;', [adjustmentId]);
}

// ============================================================
// Timetable Slots (Versioned & Conflict-Safe)
// ============================================================

const SLOT_WITH_SUBJECT_SELECT = `
  SELECT ts.id,
         ts.day_or_day_order as day_of_week,
         ts.period as period_num,
         COALESCE(
           ts.end_period_num,
           CASE WHEN ts.period_span > 1 THEN ts.period + ts.period_span - 1 ELSE NULL END
         ) as end_period_num,
         ts.subject_id,
         ts.effective_from,
         ts.effective_to,
         ts.needs_resolution,
         ts.period_span,
         ts.is_lab,
         ts.room,
         ts.batch,
         s.name as subject_name,
         CASE WHEN s.is_lab = 1 OR s.type = 'lab' THEN 'lab' ELSE 'theory' END as subject_type,
         COALESCE(ts.start_time, pt_start.start_time) as start_time,
         COALESCE(ts.end_time, pt_end.end_time) as end_time
  FROM timetable_slots ts
  JOIN subjects s ON ts.subject_id = s.id
  LEFT JOIN period_timings pt_start
    ON ts.student_id = pt_start.student_id
   AND ts.semester_id = pt_start.semester_id
   AND ts.period = pt_start.period_num
  LEFT JOIN period_timings pt_end
    ON ts.student_id = pt_end.student_id
   AND ts.semester_id = pt_end.semester_id
   AND COALESCE(
         ts.end_period_num,
         CASE WHEN ts.period_span > 1 THEN ts.period + ts.period_span - 1 ELSE ts.period END
       ) = pt_end.period_num
`;

function mapSlotRow(row: any): TimetableSlotWithSubject {
  return {
    id: row.id,
    day_of_week: row.day_of_week,
    period_num: row.period_num,
    end_period_num: row.end_period_num ?? null,
    subject_id: row.subject_id,
    effective_from: row.effective_from ?? null,
    effective_to: row.effective_to ?? null,
    needs_resolution: row.needs_resolution ?? 0,
    period_span: row.period_span ?? 1,
    is_lab: row.is_lab ?? 0,
    room: row.room ?? null,
    batch: row.batch ?? null,
    subject_name: row.subject_name,
    subject_type: row.subject_type,
    start_time: row.start_time ?? undefined,
    end_time: row.end_time ?? undefined,
    is_extra: Boolean(row.is_extra),
  };
}

export async function getAllSlots(db: SQLiteDatabase): Promise<TimetableSlotWithSubject[]> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return [];

  const rows = await db.getAllAsync<any>(
    `${SLOT_WITH_SUBJECT_SELECT}
     WHERE ts.student_id = ? AND ts.semester_id = ?
     ORDER BY ts.day_or_day_order, ts.period, ts.created_at, ts.id;`,
    [ctx.studentId, ctx.semesterId]
  );
  return rows.map(mapSlotRow);
}

export async function getActiveSlots(db: SQLiteDatabase): Promise<TimetableSlotWithSubject[]> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return [];

  const rows = await db.getAllAsync<any>(
    `${SLOT_WITH_SUBJECT_SELECT}
     WHERE ts.student_id = ? AND ts.semester_id = ? AND ts.effective_to IS NULL
     ORDER BY ts.day_or_day_order, ts.period, ts.created_at, ts.id;`,
    [ctx.studentId, ctx.semesterId]
  );
  return rows.map(mapSlotRow);
}

export async function getExtraClassesForDate(
  db: SQLiteDatabase,
  dateStr: string
): Promise<TimetableSlotWithSubject[]> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return [];

  const rows = await db.getAllAsync<any>(
    `SELECT ov.id,
            ov.date as day_of_week,
            COALESCE(ov.period, 1) as period_num,
            NULL as end_period_num,
            ov.original_subject_id as subject_id,
            ov.date as effective_from,
            ov.date as effective_to,
            0 as needs_resolution,
            1 as period_span,
            s.is_lab,
            s.name as subject_name,
            CASE WHEN s.is_lab = 1 OR s.type = 'lab' THEN 'lab' ELSE 'theory' END as subject_type,
            pt.start_time,
            pt.end_time,
            1 as is_extra
     FROM daily_overrides ov
     JOIN subjects s ON ov.original_subject_id = s.id
     LEFT JOIN period_timings pt
       ON ov.student_id = pt.student_id
      AND ov.semester_id = pt.semester_id
      AND COALESCE(ov.period, 1) = pt.period_num
     WHERE ov.student_id = ? AND ov.semester_id = ? AND ov.date = ? AND ov.status = 'extra'
     ORDER BY COALESCE(ov.period, 1), ov.created_at;`,
    [ctx.studentId, ctx.semesterId, dateStr]
  );

  return rows.map(mapSlotRow);
}

export async function getSlotsForDay(
  db: SQLiteDatabase,
  dayOfWeek: string,
  dateStr?: string
): Promise<TimetableSlotWithSubject[]> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return [];

  if (dateStr) {
    const rows = await db.getAllAsync<any>(
      `${SLOT_WITH_SUBJECT_SELECT}
       WHERE ts.student_id = ? AND ts.semester_id = ?
         AND ts.day_or_day_order = ?
         AND (ts.effective_from IS NULL OR ts.effective_from <= ?)
         AND (ts.effective_to IS NULL OR ts.effective_to >= ?)
       ORDER BY ts.period, ts.created_at, ts.id;`,
      [ctx.studentId, ctx.semesterId, dayOfWeek, dateStr, dateStr]
    );
    const eligibleScheduled = selectEligibleSlotsForDay(rows.map(mapSlotRow), dateStr);
    const extraClasses = await getExtraClassesForDate(db, dateStr);
    return [...eligibleScheduled, ...extraClasses].sort(
      (a, b) => a.period_num - b.period_num || a.subject_name.localeCompare(b.subject_name)
    );
  }

  const rows = await db.getAllAsync<any>(
    `${SLOT_WITH_SUBJECT_SELECT}
     WHERE ts.student_id = ? AND ts.semester_id = ?
       AND ts.day_or_day_order = ?
       AND ts.effective_to IS NULL
     ORDER BY ts.period, ts.created_at, ts.id;`,
    [ctx.studentId, ctx.semesterId, dayOfWeek]
  );
  return selectEligibleSlotsForDay(rows.map(mapSlotRow));
}

async function closeOrDeleteSlotForProspectiveChange(
  db: SQLiteDatabase,
  studentId: string,
  slotId: string,
  effectiveDate: string
): Promise<void> {
  const existing = await db.getFirstAsync<{
    id: string;
    effective_from: string | null;
  }>('SELECT id, effective_from FROM timetable_slots WHERE id = ?;', [slotId]);
  if (!existing) return;

  if (existing.effective_from && existing.effective_from >= effectiveDate) {
    await db.runAsync('DELETE FROM timetable_slots WHERE id = ?;', [slotId]);
    await enqueueSync(db, studentId, 'timetable_slots', 'delete', { id: slotId });
    return;
  }

  const prevDate = getPreviousDateStr(effectiveDate);
  const now = new Date().toISOString();
  await db.runAsync(
    'UPDATE timetable_slots SET effective_to = ?, updated_at = ? WHERE id = ?;',
    [prevDate, now, slotId]
  );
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
  studentId: string,
  semesterId: string,
  dayOfWeek: string,
  startPeriod: number,
  endPeriod: number | null | undefined,
  excludeSlotId?: string
): Promise<number> {
  const sameDaySlots = await db.getAllAsync<{
    id: string;
    period: number;
    end_period_num: number | null;
    period_span: number;
  }>(
    `SELECT id, period, end_period_num, period_span
     FROM timetable_slots
     WHERE student_id = ? AND semester_id = ? AND day_or_day_order = ?;`,
    [studentId, semesterId, dayOfWeek]
  );

  let deletedCount = 0;
  for (const row of sameDaySlots) {
    if (excludeSlotId !== undefined && row.id === excludeSlotId) continue;
    const rowEnd =
      row.end_period_num ?? (row.period_span > 1 ? row.period + row.period_span - 1 : null);
    if (doPeriodRangesOverlap(startPeriod, endPeriod, row.period, rowEnd)) {
      await db.runAsync('DELETE FROM timetable_slots WHERE id = ?;', [row.id]);
      await enqueueSync(db, studentId, 'timetable_slots', 'delete', { id: row.id });
      deletedCount++;
    }
  }
  return deletedCount;
}

async function refreshNeedsResolutionForDay(
  db: SQLiteDatabase,
  studentId: string,
  semesterId: string,
  dayOfWeek: string
): Promise<void> {
  const active = await db.getAllAsync<{
    id: string;
    period: number;
    end_period_num: number | null;
    period_span: number;
    needs_resolution: number;
  }>(
    `SELECT id, period, end_period_num, period_span, needs_resolution
     FROM timetable_slots
     WHERE student_id = ? AND semester_id = ? AND day_or_day_order = ? AND effective_to IS NULL
     ORDER BY created_at ASC, id ASC;`,
    [studentId, semesterId, dayOfWeek]
  );

  const overlappingIds = new Set<string>();
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const aEnd =
        active[i].end_period_num ??
        (active[i].period_span > 1 ? active[i].period + active[i].period_span - 1 : null);
      const bEnd =
        active[j].end_period_num ??
        (active[j].period_span > 1 ? active[j].period + active[j].period_span - 1 : null);
      if (doPeriodRangesOverlap(active[i].period, aEnd, active[j].period, bEnd)) {
        overlappingIds.add(active[i].id);
        overlappingIds.add(active[j].id);
      }
    }
  }

  for (const row of active) {
    const nextFlag = overlappingIds.has(row.id) ? 1 : 0;
    if ((row.needs_resolution ?? 0) !== nextFlag) {
      await db.runAsync('UPDATE timetable_slots SET needs_resolution = ? WHERE id = ?;', [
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
  subjectId: string,
  options?: {
    effectiveFrom?: string | null;
    endPeriodNum?: number | null;
    onConflict?: SlotConflictResolution;
    startTime?: string | null;
    endTime?: string | null;
    room?: string | null;
    isLab?: boolean;
  }
): Promise<string> {
  const { studentId, semesterId } = await ensureActiveContext(db);
  const effectiveFrom = options?.effectiveFrom ?? null;
  const endPeriodNum =
    options?.endPeriodNum != null && options.endPeriodNum > periodNum
      ? options.endPeriodNum
      : null;
  const span = endPeriodNum ? endPeriodNum - periodNum + 1 : 1;
  const onConflict = options?.onConflict ?? 'fail';
  const targetEffectiveFrom = resolveTargetEffectiveFrom(effectiveFrom, onConflict);

  const allOnDayRows = await db.getAllAsync<any>(
    `${SLOT_WITH_SUBJECT_SELECT}
     WHERE ts.student_id = ? AND ts.semester_id = ? AND ts.day_or_day_order = ?
     ORDER BY ts.created_at ASC, ts.id ASC;`,
    [studentId, semesterId, dayOfWeek]
  );
  const allOnDay = allOnDayRows.map(mapSlotRow);

  const overlappingActive = allOnDay.filter(
    (row) =>
      row.effective_to === null &&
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

  const newSlotId = generateUuid();
  const now = new Date().toISOString();
  const isLabFlag = options?.isLab || span > 1 ? 1 : 0;

  await db.withTransactionAsync(async () => {
    let insertedEffectiveFrom: string | null = effectiveFrom;

    if (onConflict === 'replace_prospective') {
      const changeDate = effectiveFrom ?? formatDate(new Date());
      for (const existing of overlappingActive) {
        await closeOrDeleteSlotForProspectiveChange(db, studentId, existing.id, changeDate);
      }
      await refreshNeedsResolutionForDay(db, studentId, semesterId, dayOfWeek);
      insertedEffectiveFrom = changeDate;
    } else if (onConflict === 'replace_retrospective') {
      await deleteOverlappingSlotsForWholeSemester(
        db,
        studentId,
        semesterId,
        dayOfWeek,
        periodNum,
        endPeriodNum
      );
      await refreshNeedsResolutionForDay(db, studentId, semesterId, dayOfWeek);
      insertedEffectiveFrom = null;
    }

    await db.runAsync(
      `INSERT INTO timetable_slots (
         id, student_id, semester_id, day_or_day_order, period, end_period_num,
         start_time, end_time, subject_id, room, is_lab, period_span,
         effective_from, effective_to, needs_resolution, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?);`,
      [
        newSlotId,
        studentId,
        semesterId,
        dayOfWeek,
        periodNum,
        endPeriodNum,
        options?.startTime ?? null,
        options?.endTime ?? null,
        subjectId,
        options?.room ?? null,
        isLabFlag,
        span,
        insertedEffectiveFrom,
        now,
        now,
      ]
    );

    await enqueueSync(db, studentId, 'timetable_slots', 'insert', {
      id: newSlotId,
      student_id: studentId,
      semester_id: semesterId,
      day_or_day_order: dayOfWeek,
      period: periodNum,
      start_time: options?.startTime ?? null,
      end_time: options?.endTime ?? null,
      subject_id: subjectId,
      room: options?.room ?? null,
      is_lab: isLabFlag === 1,
      period_span: span,
      created_at: now,
      updated_at: now,
    });
  });

  return newSlotId;
}

export async function deleteSlot(db: SQLiteDatabase, id: string): Promise<void> {
  const existing = await db.getFirstAsync<{
    student_id: string;
    semester_id: string;
    day_or_day_order: string;
  }>('SELECT student_id, semester_id, day_or_day_order FROM timetable_slots WHERE id = ?;', [id]);
  await db.runAsync('DELETE FROM timetable_slots WHERE id = ?;', [id]);
  if (existing) {
    await enqueueSync(db, existing.student_id, 'timetable_slots', 'delete', { id });
    await refreshNeedsResolutionForDay(
      db,
      existing.student_id,
      existing.semester_id,
      existing.day_or_day_order
    );
  }
}

export async function deleteSlotWholeSemester(db: SQLiteDatabase, id: string): Promise<void> {
  const target = await db.getFirstAsync<{
    id: string;
    student_id: string;
    semester_id: string;
    day_or_day_order: string;
    period: number;
    end_period_num: number | null;
    period_span: number;
    needs_resolution: number;
  }>('SELECT * FROM timetable_slots WHERE id = ?;', [id]);
  if (!target) return;

  const endPeriod =
    target.end_period_num ??
    (target.period_span > 1 ? target.period + target.period_span - 1 : null);

  await db.withTransactionAsync(async () => {
    if ((target.needs_resolution ?? 0) === 1) {
      await db.runAsync('DELETE FROM timetable_slots WHERE id = ?;', [target.id]);
      await enqueueSync(db, target.student_id, 'timetable_slots', 'delete', { id: target.id });
    } else {
      await deleteOverlappingSlotsForWholeSemester(
        db,
        target.student_id,
        target.semester_id,
        target.day_or_day_order,
        target.period,
        endPeriod
      );
    }
    await refreshNeedsResolutionForDay(
      db,
      target.student_id,
      target.semester_id,
      target.day_or_day_order
    );
  });
}

export async function deleteSlotProspective(
  db: SQLiteDatabase,
  id: string,
  effectiveDate: string = formatDate(new Date())
): Promise<void> {
  const target = await db.getFirstAsync<{
    student_id: string;
    semester_id: string;
    day_or_day_order: string;
  }>('SELECT student_id, semester_id, day_or_day_order FROM timetable_slots WHERE id = ?;', [id]);
  if (!target) return;

  await db.withTransactionAsync(async () => {
    await closeOrDeleteSlotForProspectiveChange(db, target.student_id, id, effectiveDate);
    await refreshNeedsResolutionForDay(
      db,
      target.student_id,
      target.semester_id,
      target.day_or_day_order
    );
  });
}

export async function resolveSlotConflict(
  db: SQLiteDatabase,
  keepSlotId: string,
  mode: 'prospective' | 'retrospective',
  effectiveDate: string = formatDate(new Date())
): Promise<void> {
  const keepSlot = await db.getFirstAsync<{
    id: string;
    student_id: string;
    semester_id: string;
    day_or_day_order: string;
    period: number;
    end_period_num: number | null;
    period_span: number;
    subject_id: string;
    start_time: string | null;
    end_time: string | null;
    room: string | null;
    is_lab: number;
    batch: string | null;
    effective_from: string | null;
  }>('SELECT * FROM timetable_slots WHERE id = ?;', [keepSlotId]);
  if (!keepSlot) return;

  const keepEnd =
    keepSlot.end_period_num ??
    (keepSlot.period_span > 1 ? keepSlot.period + keepSlot.period_span - 1 : null);

  await db.withTransactionAsync(async () => {
    const now = new Date().toISOString();

    if (mode === 'retrospective') {
      await deleteOverlappingSlotsForWholeSemester(
        db,
        keepSlot.student_id,
        keepSlot.semester_id,
        keepSlot.day_or_day_order,
        keepSlot.period,
        keepEnd,
        keepSlot.id
      );
      await db.runAsync(
        `UPDATE timetable_slots
         SET effective_from = NULL, effective_to = NULL, needs_resolution = 0, updated_at = ?
         WHERE id = ?;`,
        [now, keepSlot.id]
      );
    } else {
      const sameDayActive = await db.getAllAsync<{
        id: string;
        period: number;
        end_period_num: number | null;
        period_span: number;
        effective_from: string | null;
      }>(
        `SELECT id, period, end_period_num, period_span, effective_from
         FROM timetable_slots
         WHERE student_id = ? AND semester_id = ? AND day_or_day_order = ? AND effective_to IS NULL;`,
        [keepSlot.student_id, keepSlot.semester_id, keepSlot.day_or_day_order]
      );

      const prevDate = getPreviousDateStr(effectiveDate);
      let hasHistoricalOverlap = false;

      for (const row of sameDayActive) {
        if (row.id === keepSlot.id) continue;
        const rowEnd =
          row.end_period_num ?? (row.period_span > 1 ? row.period + row.period_span - 1 : null);
        if (doPeriodRangesOverlap(keepSlot.period, keepEnd, row.period, rowEnd)) {
          if (row.effective_from && row.effective_from >= effectiveDate) {
            await db.runAsync('DELETE FROM timetable_slots WHERE id = ?;', [row.id]);
            await enqueueSync(db, keepSlot.student_id, 'timetable_slots', 'delete', { id: row.id });
          } else {
            hasHistoricalOverlap = true;
            await db.runAsync(
              `UPDATE timetable_slots
               SET effective_to = ?, needs_resolution = 1, updated_at = ?
               WHERE id = ?;`,
              [prevDate, now, row.id]
            );
          }
        }
      }

      const keepHadPreEffectiveHistory =
        !keepSlot.effective_from || keepSlot.effective_from < effectiveDate;

      if (hasHistoricalOverlap && keepHadPreEffectiveHistory) {
        await db.runAsync(
          `INSERT INTO timetable_slots (
             id, student_id, semester_id, day_or_day_order, period, end_period_num,
             start_time, end_time, subject_id, room, is_lab, period_span,
             effective_from, effective_to, needs_resolution, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?);`,
          [
            generateUuid(),
            keepSlot.student_id,
            keepSlot.semester_id,
            keepSlot.day_or_day_order,
            keepSlot.period,
            keepSlot.end_period_num,
            keepSlot.start_time,
            keepSlot.end_time,
            keepSlot.subject_id,
            keepSlot.room,
            keepSlot.is_lab,
            keepSlot.period_span,
            keepSlot.effective_from,
            prevDate,
            now,
            now,
          ]
        );
        await db.runAsync(
          `UPDATE timetable_slots
           SET effective_from = ?, effective_to = NULL, needs_resolution = 0, updated_at = ?
           WHERE id = ?;`,
          [effectiveDate, now, keepSlot.id]
        );
      } else {
        await db.runAsync(
          'UPDATE timetable_slots SET needs_resolution = 0, updated_at = ? WHERE id = ?;',
          [now, keepSlot.id]
        );
      }
    }

    await refreshNeedsResolutionForDay(
      db,
      keepSlot.student_id,
      keepSlot.semester_id,
      keepSlot.day_or_day_order
    );
  });
}

export async function deleteSlotByDayAndPeriod(
  db: SQLiteDatabase,
  dayOfWeek: string,
  periodNum: number
): Promise<void> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return;

  const slot = await db.getFirstAsync<{ id: string }>(
    `SELECT id FROM timetable_slots
     WHERE student_id = ? AND semester_id = ? AND day_or_day_order = ? AND period = ? AND effective_to IS NULL;`,
    [ctx.studentId, ctx.semesterId, dayOfWeek, periodNum]
  );
  if (slot) {
    await deleteSlot(db, slot.id);
  }
}

export async function bulkInsertSlots(
  db: SQLiteDatabase,
  slots: { day_of_week: string; period_num: number; subject_id: string }[]
): Promise<void> {
  for (const slot of slots) {
    await addSlot(db, slot.day_of_week, slot.period_num, slot.subject_id);
  }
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

  const normalizedSlots: Array<{
    day: string;
    period_number: number;
    end_period_number: number | null;
    subject_raw: string;
    is_lab: boolean;
    start_time?: string | null;
    end_time?: string | null;
    room?: string | null;
  }> = [];

  for (const rawSlot of data.slots) {
    const trimmedName = rawSlot.subject_raw.trim();
    const startP = rawSlot.period_number;
    const endP =
      rawSlot.end_period_number != null && rawSlot.end_period_number > startP
        ? rawSlot.end_period_number
        : null;

    if (!trimmedName) {
      throw new Error('Timetable slot subject name cannot be empty.');
    }
    if (!Number.isInteger(startP) || startP < 1) {
      throw new Error(`Invalid period number "${startP}" on ${rawSlot.day}.`);
    }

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
      start_time: rawSlot.start_time ?? null,
      end_time: rawSlot.end_time ?? null,
      room: rawSlot.room ?? null,
    });
  }

  const { studentId, semesterId } = await ensureActiveContext(db);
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
  const now = new Date().toISOString();

  await db.withTransactionAsync(async () => {
    const subjectMap = new Map<string, { id: string; type: 'theory' | 'lab' }>();
    for (const s of existingSubjects) {
      subjectMap.set(s.name.trim().toLowerCase(), { id: s.id, type: s.type });
    }

    for (const slot of normalizedSlots) {
      const nameKey = slot.subject_raw.toLowerCase();
      const existingSubj = subjectMap.get(nameKey);
      if (!existingSubj) {
        const subId = generateUuid();
        const type: 'theory' | 'lab' = slot.is_lab ? 'lab' : 'theory';
        const isLabInt = slot.is_lab ? 1 : 0;
        await db.runAsync(
          `INSERT INTO subjects (id, student_id, semester_id, name, type, is_lab, manual_held_offset, manual_attended_offset, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?);`,
          [subId, studentId, semesterId, slot.subject_raw, type, isLabInt, now, now]
        );
        await enqueueSync(db, studentId, 'subjects', 'insert', {
          id: subId,
          student_id: studentId,
          semester_id: semesterId,
          name: slot.subject_raw,
          type: 'ug',
          is_lab: isLabInt === 1,
          created_at: now,
          updated_at: now,
        });
        subjectMap.set(nameKey, { id: subId, type });
        importedSubjects++;
      } else if (slot.is_lab && existingSubj.type !== 'lab') {
        await db.runAsync(
          `UPDATE subjects SET type = 'lab', is_lab = 1, updated_at = ? WHERE id = ?;`,
          [now, existingSubj.id]
        );
        existingSubj.type = 'lab';
      }
    }

    const touchedDays = new Set<string>();

    for (const slot of normalizedSlots) {
      const subjectInfo = subjectMap.get(slot.subject_raw.toLowerCase());
      if (!subjectInfo) continue;

      const currentOnDay = await db.getAllAsync<{
        id: string;
        subject_id: string;
        period: number;
        end_period_num: number | null;
        period_span: number;
        effective_from: string | null;
        effective_to: string | null;
        needs_resolution: number;
      }>(
        `SELECT id, subject_id, period, end_period_num, period_span, effective_from, effective_to, needs_resolution
         FROM timetable_slots
         WHERE student_id = ? AND semester_id = ? AND day_or_day_order = ?
         ORDER BY created_at ASC, id ASC;`,
        [studentId, semesterId, slot.day]
      );

      const normalizedDayRows = currentOnDay.map((row) => ({
        ...row,
        endPeriod:
          row.end_period_num ??
          (row.period_span > 1 ? row.period + row.period_span - 1 : null),
      }));

      const overlappingActive = normalizedDayRows.filter(
        (row) =>
          row.effective_to === null &&
          doPeriodRangesOverlap(slot.period_number, slot.end_period_number, row.period, row.endPeriod)
      );
      const overlappingClosed = checkHistoricalClosed
        ? normalizedDayRows.filter(
            (row) =>
              row.effective_to !== null &&
              doPeriodRangesOverlap(
                slot.period_number,
                slot.end_period_number,
                row.period,
                row.endPeriod
              )
          )
        : [];

      const isExactIdempotentMatch =
        overlappingActive.length === 1 &&
        (overlappingActive[0].needs_resolution ?? 0) === 0 &&
        overlappingActive[0].subject_id === subjectInfo.id &&
        overlappingActive[0].period === slot.period_number &&
        overlappingActive[0].endPeriod === slot.end_period_number &&
        doesEffectiveStartCover(overlappingActive[0].effective_from, targetEffectiveFrom) &&
        overlappingClosed.length === 0;

      if (isExactIdempotentMatch) {
        skippedDuplicates++;
        continue;
      }

      const span = slot.end_period_number ? slot.end_period_number - slot.period_number + 1 : 1;
      const isLabFlag = slot.is_lab || span > 1 ? 1 : 0;
      const slotId = generateUuid();
      let insertedEffectiveFrom: string | null = effectiveFrom;

      if (onConflict === 'replace_retrospective') {
        const deleted = await deleteOverlappingSlotsForWholeSemester(
          db,
          studentId,
          semesterId,
          slot.day,
          slot.period_number,
          slot.end_period_number
        );
        if (deleted > 0) replacedSlots += deleted;
        insertedEffectiveFrom = null;
      } else {
        const changeDate = effectiveFrom ?? formatDate(new Date());
        for (const existing of overlappingActive) {
          await closeOrDeleteSlotForProspectiveChange(db, studentId, existing.id, changeDate);
          replacedSlots++;
        }
        insertedEffectiveFrom =
          overlappingActive.length > 0 && onConflict === 'replace_prospective'
            ? changeDate
            : effectiveFrom;
      }

      await db.runAsync(
        `INSERT INTO timetable_slots (
           id, student_id, semester_id, day_or_day_order, period, end_period_num,
           start_time, end_time, subject_id, room, is_lab, period_span,
           effective_from, effective_to, needs_resolution, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?);`,
        [
          slotId,
          studentId,
          semesterId,
          slot.day,
          slot.period_number,
          slot.end_period_number,
          slot.start_time ?? null,
          slot.end_time ?? null,
          subjectInfo.id,
          slot.room ?? null,
          isLabFlag,
          span,
          insertedEffectiveFrom,
          now,
          now,
        ]
      );

      await enqueueSync(db, studentId, 'timetable_slots', 'insert', {
        id: slotId,
        student_id: studentId,
        semester_id: semesterId,
        day_or_day_order: slot.day,
        period: slot.period_number,
        start_time: slot.start_time ?? null,
        end_time: slot.end_time ?? null,
        subject_id: subjectInfo.id,
        room: slot.room ?? null,
        is_lab: isLabFlag === 1,
        period_span: span,
        created_at: now,
        updated_at: now,
      });

      touchedDays.add(slot.day);
      addedSlots++;
    }

    for (const day of touchedDays) {
      await refreshNeedsResolutionForDay(db, studentId, semesterId, day);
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
// Extra Classes (daily_overrides status = 'extra')
// ============================================================

export async function getExtraOverridesBetween(
  db: SQLiteDatabase,
  startDate: string,
  endDate: string
): Promise<ExtraClassRecord[]> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return [];

  return db.getAllAsync<ExtraClassRecord>(
    `SELECT ov.id,
            ov.date,
            COALESCE(ov.period, 1) as period_num,
            ov.original_subject_id as subject_id,
            s.name as subject_name,
            CASE WHEN s.is_lab = 1 OR s.type = 'lab' THEN 'lab' ELSE 'theory' END as subject_type
     FROM daily_overrides ov
     JOIN subjects s ON ov.original_subject_id = s.id
     WHERE ov.student_id = ? AND ov.semester_id = ?
       AND ov.status = 'extra'
       AND ov.date >= ? AND ov.date <= ?
     ORDER BY ov.date ASC, COALESCE(ov.period, 1) ASC;`,
    [ctx.studentId, ctx.semesterId, startDate, endDate]
  );
}

export async function getAllDailyOverrides(
  db: SQLiteDatabase
): Promise<
  Array<{
    id: string;
    date: string;
    period: number | null;
    status: string;
    original_subject_id: string | null;
    replacement_subject_id: string | null;
    source_day_key: string | null;
    source: string;
  }>
> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return [];
  return db.getAllAsync(
    `SELECT id, date, period, status, original_subject_id, replacement_subject_id, source_day_key, source
     FROM daily_overrides
     WHERE student_id = ? AND semester_id = ?
     ORDER BY date DESC, COALESCE(period, 0) ASC;`,
    [ctx.studentId, ctx.semesterId]
  );
}

export async function deleteExtraClassOverride(
  db: SQLiteDatabase,
  overrideId: string
): Promise<void> {
  const studentId = await getActiveStudentId(db);
  await db.runAsync("DELETE FROM daily_overrides WHERE id = ? AND status = 'extra';", [
    overrideId,
  ]);
  if (studentId) {
    await enqueueSync(db, studentId, 'daily_overrides', 'delete', { id: overrideId });
  }
}

// ============================================================
// Daily Exceptions (attendance_records & daily_overrides)
// ============================================================

export async function getExceptionsForDate(
  db: SQLiteDatabase,
  date: string
): Promise<DailyException[]> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return [];

  const records = await db.getAllAsync<{
    id: string;
    period: number;
    subject_id: string;
    status: 'present' | 'absent';
  }>(
    `SELECT id, period, subject_id, status
     FROM attendance_records
     WHERE student_id = ? AND semester_id = ? AND date = ?;`,
    [ctx.studentId, ctx.semesterId, date]
  );

  const exceptions: DailyException[] = records.map((r) => ({
    id: r.id,
    date,
    period_num: r.period,
    subject_id: r.subject_id,
    status: r.status,
  }));

  const cancellations = await db.getAllAsync<{
    id: string;
    period: number;
    subject_id: string;
  }>(
    `SELECT id, period, original_subject_id as subject_id
     FROM daily_overrides
     WHERE student_id = ? AND semester_id = ? AND date = ? AND status = 'cancelled';`,
    [ctx.studentId, ctx.semesterId, date]
  );

  for (const c of cancellations) {
    if (!c.subject_id) continue;
    exceptions.push({
      id: c.id,
      date,
      period_num: c.period,
      subject_id: c.subject_id,
      status: 'cancelled',
    });
  }

  return exceptions;
}

export async function getAbsentRecords(db: SQLiteDatabase): Promise<any[]> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return [];

  return db.getAllAsync<any>(
    `SELECT ar.id, ar.date, ar.period, ar.subject_id, ar.status,
            ar.evidence_tag, ar.evidence_attachment, s.name as subject_name
     FROM attendance_records ar
     JOIN subjects s ON ar.subject_id = s.id
     WHERE ar.student_id = ? AND ar.semester_id = ? AND ar.status = 'absent'
     ORDER BY ar.date DESC, ar.period ASC;`,
    [ctx.studentId, ctx.semesterId]
  );
}

export async function setException(
  db: SQLiteDatabase,
  date: string,
  periodNum: number,
  subjectId: string,
  status: 'present' | 'absent' | 'cancelled',
  options?: { recordExplicitPresent?: boolean }
): Promise<void> {
  const { studentId, semesterId } = await ensureActiveContext(db);
  await removeException(db, date, periodNum, subjectId);

  const newId = generateUuid();
  const now = new Date().toISOString();

  if (status === 'absent' || (status === 'present' && options?.recordExplicitPresent)) {
    await db.runAsync(
      `INSERT INTO attendance_records (id, student_id, semester_id, date, period, subject_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [newId, studentId, semesterId, date, periodNum, subjectId, status, now, now]
    );
    await enqueueSync(db, studentId, 'attendance_records', 'insert', {
      id: newId,
      student_id: studentId,
      semester_id: semesterId,
      date,
      period: periodNum,
      subject_id: subjectId,
      status,
      created_at: now,
      updated_at: now,
    });
  } else if (status === 'cancelled') {
    await db.runAsync(
      `INSERT INTO daily_overrides (id, student_id, semester_id, date, period, status, original_subject_id, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'cancelled', ?, 'personal', ?, ?);`,
      [newId, studentId, semesterId, date, periodNum, subjectId, now, now]
    );
    await enqueueSync(db, studentId, 'daily_overrides', 'insert', {
      id: newId,
      student_id: studentId,
      semester_id: semesterId,
      date,
      period: periodNum,
      status: 'cancelled',
      original_subject_id: subjectId,
      source: 'personal',
      created_at: now,
      updated_at: now,
    });
  }
}

export async function removeException(
  db: SQLiteDatabase,
  date: string,
  periodNum: number,
  subjectId: string
): Promise<void> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return;

  const attendanceRows = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM attendance_records
     WHERE student_id = ? AND semester_id = ? AND date = ? AND period = ? AND subject_id = ?;`,
    [ctx.studentId, ctx.semesterId, date, periodNum, subjectId]
  );
  for (const row of attendanceRows) {
    await db.runAsync('DELETE FROM attendance_records WHERE id = ?;', [row.id]);
    await enqueueSync(db, ctx.studentId, 'attendance_records', 'delete', { id: row.id });
  }

  const cancelledRows = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM daily_overrides
     WHERE student_id = ? AND semester_id = ? AND date = ? AND period = ? AND original_subject_id = ? AND status = 'cancelled';`,
    [ctx.studentId, ctx.semesterId, date, periodNum, subjectId]
  );
  for (const row of cancelledRows) {
    await db.runAsync('DELETE FROM daily_overrides WHERE id = ?;', [row.id]);
    await enqueueSync(db, ctx.studentId, 'daily_overrides', 'delete', { id: row.id });
  }
}

export async function getExceptionsBetween(
  db: SQLiteDatabase,
  startDate: string,
  endDate: string
): Promise<DailyException[]> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return [];

  const records = await db.getAllAsync<{
    id: string;
    date: string;
    period: number;
    subject_id: string;
    status: 'present' | 'absent';
  }>(
    `SELECT id, date, period, subject_id, status
     FROM attendance_records
     WHERE student_id = ? AND semester_id = ? AND date >= ? AND date <= ?;`,
    [ctx.studentId, ctx.semesterId, startDate, endDate]
  );

  const cancellations = await db.getAllAsync<{
    id: string;
    date: string;
    period: number;
    subject_id: string;
  }>(
    `SELECT id, date, COALESCE(period, 1) as period, original_subject_id as subject_id
     FROM daily_overrides
     WHERE student_id = ? AND semester_id = ? AND date >= ? AND date <= ? AND status = 'cancelled';`,
    [ctx.studentId, ctx.semesterId, startDate, endDate]
  );

  const combined: DailyException[] = records.map((r) => ({
    id: r.id,
    date: r.date,
    period_num: r.period,
    subject_id: r.subject_id,
    status: r.status,
  }));

  for (const c of cancellations) {
    if (!c.subject_id) continue;
    combined.push({
      id: c.id,
      date: c.date,
      period_num: c.period,
      subject_id: c.subject_id,
      status: 'cancelled',
    });
  }

  return combined.sort((a, b) => a.date.localeCompare(b.date) || a.period_num - b.period_num);
}

/**
 * Returns unmarked dates in the past 10 days inside the active semester window
 * (excluding Sundays, exam ranges, holidays, and days with no eligible slots).
 */
export async function getUnmarkedDays(db: SQLiteDatabase): Promise<string[]> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return [];

  const semester = await db.getFirstAsync<{ start_date: string; end_date: string }>(
    'SELECT start_date, end_date FROM semesters WHERE id = ?;',
    [ctx.semesterId]
  );
  if (!semester?.start_date) return [];

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayStr = formatDate(today);
  const effectiveEndStr = getEffectiveEndDateStr(semester.end_date, todayStr);
  if (semester.start_date > effectiveEndStr) return [];

  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const candidateDates: { dateStr: string; dayOfWeek: string }[] = [];

  for (let i = 1; i <= 10; i++) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const dateStr = formatDate(d);
    if (dateStr < semester.start_date || dateStr > effectiveEndStr) continue;
    const dayOfWeek = dayNames[d.getDay()];
    if (dayOfWeek === 'Sunday') continue;
    candidateDates.push({ dateStr, dayOfWeek });
  }

  if (candidateDates.length === 0) return [];

  const calendarBlocks = await getExamPeriods(db);
  const allSlots = await getAllSlots(db);
  const slotsByDay = new Map<string, TimetableSlotWithSubject[]>();
  for (const sl of allSlots) {
    const list = slotsByDay.get(sl.day_of_week) ?? [];
    list.push(sl);
    slotsByDay.set(sl.day_of_week, list);
  }

  const validDates = candidateDates.filter((c) => {
    const blocked = calendarBlocks.some(
      (b) => c.dateStr >= b.start_date && c.dateStr <= b.end_date
    );
    if (blocked) return false;
    const daySlots = selectEligibleSlotsForDay(slotsByDay.get(c.dayOfWeek) ?? [], c.dateStr);
    return daySlots.length > 0;
  });

  if (validDates.length === 0) return [];

  const dateList = validDates.map((c) => c.dateStr);
  const placeholders = dateList.map(() => '?').join(',');
  const [recordedDates, overrideDates] = await Promise.all([
    db.getAllAsync<{ date: string }>(
      `SELECT DISTINCT date FROM attendance_records WHERE student_id = ? AND semester_id = ? AND date IN (${placeholders});`,
      [ctx.studentId, ctx.semesterId, ...dateList]
    ),
    db.getAllAsync<{ date: string }>(
      `SELECT DISTINCT date FROM daily_overrides WHERE student_id = ? AND semester_id = ? AND date IN (${placeholders});`,
      [ctx.studentId, ctx.semesterId, ...dateList]
    ),
  ]);

  const markedSet = new Set([
    ...recordedDates.map((r) => r.date),
    ...overrideDates.map((r) => r.date),
  ]);

  return validDates
    .filter((c) => !markedSet.has(c.dateStr))
    .map((c) => c.dateStr)
    .sort();
}

// ============================================================
// Exam / Calendar Periods
// ============================================================

export async function getExamPeriods(db: SQLiteDatabase): Promise<ExamPeriod[]> {
  const ctx = await getActiveStudentAndSemester(db);
  if (!ctx) return [];

  const records = await db.getAllAsync<{
    id: string;
    name: string | null;
    start_date: string;
    end_date: string | null;
    type: 'exam' | 'holiday' | 'working';
  }>(
    `SELECT id, description as name, date as start_date, COALESCE(end_date, date) as end_date, type
     FROM academic_calendar
     WHERE student_id = ? AND semester_id = ? AND type IN ('exam', 'holiday')
     ORDER BY date ASC;`,
    [ctx.studentId, ctx.semesterId]
  );

  return records.map((r) => ({
    id: r.id,
    name: r.name || (r.type === 'holiday' ? 'Holiday' : 'Exam'),
    start_date: r.start_date,
    end_date: r.end_date ?? r.start_date,
    type: r.type,
  }));
}

export async function addExamPeriod(
  db: SQLiteDatabase,
  name: string,
  startDate: string,
  endDate: string,
  type: 'exam' | 'holiday' = 'exam'
): Promise<string> {
  const { studentId, semesterId } = await ensureActiveContext(db);
  const id = generateUuid();
  const trimmedName = name.trim() || (type === 'holiday' ? 'Holiday' : 'Exam');
  const resolvedEnd = endDate && endDate >= startDate ? endDate : startDate;
  const now = new Date().toISOString();

  await db.runAsync(
    `INSERT INTO academic_calendar (id, student_id, semester_id, date, end_date, type, description, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
    [id, studentId, semesterId, startDate, resolvedEnd, type, trimmedName, now, now]
  );

  await enqueueSync(db, studentId, 'academic_calendar', 'insert', {
    id,
    student_id: studentId,
    semester_id: semesterId,
    date: startDate,
    type,
    description: trimmedName,
    created_at: now,
    updated_at: now,
  });

  return id;
}

export async function deleteExamPeriod(db: SQLiteDatabase, id: string): Promise<void> {
  const studentId = await getActiveStudentId(db);
  await db.runAsync('DELETE FROM academic_calendar WHERE id = ?;', [id]);
  if (studentId) {
    await enqueueSync(db, studentId, 'academic_calendar', 'delete', { id });
  }
}

// ============================================================
// Reset Data
// ============================================================

export async function resetAllData(db: SQLiteDatabase): Promise<void> {
  await db.withTransactionAsync(async () => {
    await db.execAsync(`
      DELETE FROM pending_sync;
      DELETE FROM crowd_reports;
      DELETE FROM class_group_members;
      DELETE FROM class_groups;
      DELETE FROM manual_adjustments;
      DELETE FROM attendance_records;
      DELETE FROM daily_overrides;
      DELETE FROM timetable_slots;
      DELETE FROM period_timings;
      DELETE FROM academic_calendar;
      DELETE FROM subjects;
      DELETE FROM semesters;
      DELETE FROM students;
    `);
  });
  emitAppReset();
}

// Helper kept exported for tests or callers verifying day span normalization
export { parseDate };
