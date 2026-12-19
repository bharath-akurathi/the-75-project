/**
 * The 75 Project — Unified Attendance Calculation Engine
 * Single calculation path for eligible scheduled occurrences, exceptions, exam exclusions,
 * dated manual adjustments, legacy offsets, attendance logs, and 75% eligibility/rounding.
 */

import type { SQLiteDatabase } from 'expo-sqlite';
import {
  getAllSlots,
  getAllSubjects,
  getExamPeriods,
  getExceptionsBetween,
  getManualAdjustments,
  getPreferences,
  type DailyException,
  type ExamPeriod,
  type ManualAdjustment,
  type ManualAdjustmentActionType,
  type Subject,
  type TimetableSlotWithSubject,
} from './queries';
import {
  formatDate,
  getDayOfWeek,
  getEffectiveEndDateStr,
  parseDate,
} from '@/utils/dateHelpers';
import { selectEligibleSlotsForDay } from './slotEligibility';
import { minutesToClockTime } from '@/utils/timeHelpers';

// ============================================================
// Exact 75% Threshold & Display Formatting Helpers (A5)
// ============================================================

export function isAttendanceEligible(attended: number, held: number): boolean {
  return held > 0 && 4 * attended >= 3 * held;
}

export function getDisplayPercentageNumber(attended: number, held: number): number | null {
  if (held <= 0) return null;
  const raw = (attended / held) * 100;
  let rounded = Math.round(raw * 100) / 100;
  // Never display >= 75.00% when integer eligibility 4 * attended >= 3 * held fails
  if (!isAttendanceEligible(attended, held) && rounded >= 75) {
    rounded = Math.floor(raw * 100) / 100;
    if (rounded >= 75) rounded = 74.99;
  }
  return rounded;
}

export function formatAttendancePercentage(attended: number, held: number): string {
  const num = getDisplayPercentageNumber(attended, held);
  if (num === null) return 'No classes held';
  return `${num.toFixed(2)}%`;
}

export function formatAttendanceCsvPercentage(attended: number, held: number): string {
  const num = getDisplayPercentageNumber(attended, held);
  if (num === null) return 'No classes held';
  return num.toFixed(2);
}

// ============================================================
// Safe-to-Skip / Recovery Formulas (Integer-Exact)
// ============================================================

export function calculateSafeBunks(attended: number, held: number): number {
  if (held <= 0) return 0;
  return Math.floor((4 * attended - 3 * held) / 3);
}

export function calculateClassesNeeded(attended: number, held: number): number {
  if (held <= 0 || isAttendanceEligible(attended, held)) return 0;
  return 3 * held - 4 * attended;
}

// ============================================================
// Report & History Types
// ============================================================

export interface AggregateResult {
  totalHeld: number;
  totalAttended: number;
  percentage: number;
  displayPercentage: string;
  isEligible: boolean;
  safeBunks: number;
  classesNeeded: number;
}

export interface SubjectResult {
  subjectId: number;
  subjectName: string;
  held: number;
  attended: number;
  percentage: number;
  displayPercentage: string;
  isEligible: boolean;
  safeBunks: number;
  classesNeeded: number;
  datedHeldDelta?: number;
  datedAttendedDelta?: number;
  legacyHeldOffset?: number;
  legacyAttendedOffset?: number;
}

export type ClassAttendanceStatus = 'attended' | 'absent' | 'cancelled';

export interface ManualAdjustmentMeta {
  status: ClassAttendanceStatus;
  shortLabel: string;
  description: string;
  countsAsClassSession: boolean;
}

export const MANUAL_ADJUSTMENT_META: Record<ManualAdjustmentActionType, ManualAdjustmentMeta> = {
  add_held_attended: {
    status: 'attended',
    shortLabel: 'Extra · Attended',
    description: 'Added Held (Attended)',
    countsAsClassSession: true,
  },
  add_held_absent: {
    status: 'absent',
    shortLabel: 'Extra · Absent',
    description: 'Added Held (Absent)',
    countsAsClassSession: true,
  },
  remove_held_attended: {
    status: 'cancelled',
    shortLabel: 'Removed (Was Attended)',
    description: 'Removed Held (Was Attended)',
    countsAsClassSession: true,
  },
  remove_held_absent: {
    status: 'cancelled',
    shortLabel: 'Removed (Was Absent)',
    description: 'Removed Held (Was Absent)',
    countsAsClassSession: true,
  },
  add_attended: {
    status: 'attended',
    shortLabel: 'Correction (+1)',
    description: 'Attendance Correction (+1)',
    countsAsClassSession: false,
  },
  remove_attended: {
    status: 'absent',
    shortLabel: 'Correction (-1)',
    description: 'Attendance Correction (-1)',
    countsAsClassSession: false,
  },
};

export interface SubjectClassEntry {
  date: string;
  dayOfWeek: string;
  periodNum: number;
  endPeriodNum?: number | null;
  classId?: string;
  slotId?: number;
  startMinute?: number | null;
  endMinute?: number | null;
  units?: number;
  startTime?: string;
  endTime?: string;
  status: ClassAttendanceStatus;
  source?: 'scheduled' | 'manual';
  countsAsClassSession?: boolean;
  adjustmentId?: number;
  heldDelta?: number;
  attendedDelta?: number;
  actionType?: ManualAdjustmentActionType;
  actionLabel?: string;
  note?: string | null;
}

export interface ScheduleSlotInput {
  id?: number;
  class_id?: string;
  subject_id: number;
  day_of_week: string;
  period_num: number;
  end_period_num?: number | null;
  start_minute?: number | null;
  end_minute?: number | null;
  attendance_units?: number;
  start_time?: string;
  end_time?: string;
  effective_from?: string | null;
  effective_to?: string | null;
  needs_resolution?: number;
}

export interface ComputeAttendanceInput {
  semesterStart: string;
  semesterEnd?: string | null;
  todayStr?: string;
  subjects: Subject[];
  slots: ScheduleSlotInput[];
  exceptions: DailyException[];
  examPeriods: ExamPeriod[];
  manualAdjustments: ManualAdjustment[];
}

export interface AttendanceReport {
  effectiveStart: string;
  effectiveEnd: string;
  windowValid: boolean;
  aggregate: AggregateResult;
  subjectResults: SubjectResult[];
  historyBySubject: Record<number, SubjectClassEntry[]>;
}

/**
 * Single pure calculation path producing per-subject stats, aggregate totals (sum of subjects),
 * and chronological attendance history from eligible scheduled dates, exam exclusions,
 * matching exceptions, eligible dated adjustments, and legacy undated offsets.
 */
export function computeAttendanceReport({
  semesterStart,
  semesterEnd = '',
  todayStr = formatDate(new Date()),
  subjects,
  slots,
  exceptions,
  examPeriods,
  manualAdjustments,
}: ComputeAttendanceInput): AttendanceReport {
  const startStr = semesterStart?.trim() || '';
  const effectiveEnd = getEffectiveEndDateStr(semesterEnd, todayStr);

  const startDate = startStr ? parseDate(startStr) : null;
  const endDate = parseDate(effectiveEnd);
  const windowValid =
    Boolean(startStr) &&
    startDate !== null &&
    !isNaN(startDate.getTime()) &&
    !isNaN(endDate.getTime()) &&
    startStr <= effectiveEnd;

  const subjectById = new Map(subjects.map((s) => [s.id, s]));
  const accumulators = new Map<
    number,
    {
      rawHeld: number;
      rawAttended: number;
      datedHeldDelta: number;
      datedAttendedDelta: number;
    }
  >();

  for (const subject of subjects) {
    accumulators.set(subject.id, {
      rawHeld: subject.manual_held_offset,
      rawAttended: subject.manual_attended_offset,
      datedHeldDelta: 0,
      datedAttendedDelta: 0,
    });
  }

  const historyBySubject: Record<number, SubjectClassEntry[]> = {};

  if (windowValid && startDate) {
    startDate.setHours(0, 0, 0, 0);
    endDate.setHours(0, 0, 0, 0);

    const slotsByDay: Record<string, ScheduleSlotInput[]> = {};
    for (const slot of slots) {
      if (!slotsByDay[slot.day_of_week]) slotsByDay[slot.day_of_week] = [];
      slotsByDay[slot.day_of_week].push(slot);
    }

    const exceptionByClass = new Map<string, DailyException['status']>();
    const exceptionMap = new Map<string, DailyException['status']>();
    for (const ex of exceptions) {
      if (ex.class_id) {
        exceptionByClass.set(`${ex.date}|${ex.class_id}`, ex.status);
      } else {
        // Only index legacy exceptions without a stable class_id
        exceptionMap.set(`${ex.date}|${ex.period_num}|${ex.subject_id}`, ex.status);
      }
    }

    const current = new Date(endDate);
    while (current >= startDate) {
      const dateStr = formatDate(current);
      const dayOfWeek = getDayOfWeek(current);
      const isExamDay = examPeriods.some(
        (ep) => dateStr >= ep.start_date && dateStr <= ep.end_date
      );

      if (dayOfWeek !== 'Sunday' && !isExamDay) {
        const daySlots = (slotsByDay[dayOfWeek] ?? []).filter((slot) =>
          subjectById.has(slot.subject_id)
        );
        const eligibleSlots = selectEligibleSlotsForDay(daySlots, dateStr);

        for (let idx = 0; idx < eligibleSlots.length; idx++) {
          const slot = eligibleSlots[idx];
          const hasClockTimes =
            slot.start_minute !== null &&
            slot.start_minute !== undefined &&
            slot.end_minute !== null &&
            slot.end_minute !== undefined;
          const displayPeriodNum = hasClockTimes || slot.period_num <= 0 ? idx + 1 : slot.period_num;
          const exStatus =
            (slot.class_id ? exceptionByClass.get(`${dateStr}|${slot.class_id}`) : undefined) ??
            (slot.period_num > 0
              ? exceptionMap.get(`${dateStr}|${slot.period_num}|${slot.subject_id}`)
              : undefined);
          const status: ClassAttendanceStatus = exStatus ?? 'attended';
          const units =
            slot.attendance_units && slot.attendance_units > 0 ? slot.attendance_units : 1;
          const acc = accumulators.get(slot.subject_id)!;

          if (status === 'attended') {
            acc.rawHeld += units;
            acc.rawAttended += units;
          } else if (status === 'absent') {
            acc.rawHeld += units;
          }
          // 'cancelled' contributes 0 to both held and attended

          const resolvedStartTime = hasClockTimes
            ? minutesToClockTime(slot.start_minute!)
            : slot.start_time;
          const resolvedEndTime = hasClockTimes
            ? minutesToClockTime(slot.end_minute!)
            : slot.end_time;

          if (!historyBySubject[slot.subject_id]) {
            historyBySubject[slot.subject_id] = [];
          }
          historyBySubject[slot.subject_id].push({
            date: dateStr,
            dayOfWeek,
            periodNum: displayPeriodNum,
            endPeriodNum: hasClockTimes ? null : (slot.end_period_num ?? null),
            ...(slot.class_id ? { classId: slot.class_id } : {}),
            ...(slot.id !== undefined ? { slotId: slot.id } : {}),
            ...(hasClockTimes ? { startMinute: slot.start_minute, endMinute: slot.end_minute } : {}),
            ...(units !== 1 ? { units } : {}),
            startTime: resolvedStartTime,
            endTime: resolvedEndTime,
            status,
            source: 'scheduled',
            countsAsClassSession: true,
          });
        }
      }

      current.setDate(current.getDate() - 1);
    }

    // Apply eligible dated manual adjustments within [startStr, effectiveEnd]
    for (const adj of manualAdjustments) {
      if (adj.date < startStr || adj.date > effectiveEnd) continue;
      const parsedAdj = parseDate(adj.date);
      if (isNaN(parsedAdj.getTime())) continue;
      const acc = accumulators.get(adj.subject_id);
      if (!acc) continue;

      const meta = MANUAL_ADJUSTMENT_META[adj.action_type];
      acc.rawHeld += adj.held_delta;
      acc.rawAttended += adj.attended_delta;
      acc.datedHeldDelta += adj.held_delta;
      acc.datedAttendedDelta += adj.attended_delta;

      if (!historyBySubject[adj.subject_id]) {
        historyBySubject[adj.subject_id] = [];
      }
      historyBySubject[adj.subject_id].push({
        date: adj.date,
        dayOfWeek: getDayOfWeek(parsedAdj),
        periodNum: 0,
        status: meta.status,
        source: 'manual',
        countsAsClassSession: meta.countsAsClassSession,
        adjustmentId: adj.id,
        heldDelta: adj.held_delta,
        attendedDelta: adj.attended_delta,
        actionType: adj.action_type,
        actionLabel: meta.description,
        note: adj.note,
      });
    }
  }

  for (const entries of Object.values(historyBySubject)) {
    entries.sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      const aManual = a.source === 'manual';
      const bManual = b.source === 'manual';
      if (aManual !== bManual) return aManual ? 1 : -1;
      if (aManual && bManual) return (b.adjustmentId ?? 0) - (a.adjustmentId ?? 0);
      return a.periodNum - b.periodNum;
    });
  }

  const subjectResults: SubjectResult[] = [];
  for (const subject of subjects) {
    const acc = accumulators.get(subject.id)!;
    const held = Math.max(0, acc.rawHeld);
    const attended = Math.max(0, Math.min(held, acc.rawAttended));
    const percentage = held > 0 ? (attended / held) * 100 : 0;
    const isEligible = isAttendanceEligible(attended, held);

    subjectResults.push({
      subjectId: subject.id,
      subjectName: subject.name,
      held,
      attended,
      percentage,
      displayPercentage: formatAttendancePercentage(attended, held),
      isEligible,
      safeBunks: calculateSafeBunks(attended, held),
      classesNeeded: calculateClassesNeeded(attended, held),
      datedHeldDelta: acc.datedHeldDelta,
      datedAttendedDelta: acc.datedAttendedDelta,
      legacyHeldOffset: subject.manual_held_offset,
      legacyAttendedOffset: subject.manual_attended_offset,
    });
  }

  // Lowest attendance / non-eligible first, keeping 0-held subjects cleanly sorted at the end
  subjectResults.sort((a, b) => {
    if (a.held === 0 && b.held > 0) return 1;
    if (b.held === 0 && a.held > 0) return -1;
    return a.percentage - b.percentage;
  });

  const totalHeld = subjectResults.reduce((sum, s) => sum + s.held, 0);
  const totalAttended = subjectResults.reduce((sum, s) => sum + s.attended, 0);
  const aggPct = totalHeld > 0 ? (totalAttended / totalHeld) * 100 : 0;

  const aggregate: AggregateResult = {
    totalHeld,
    totalAttended,
    percentage: aggPct,
    displayPercentage: formatAttendancePercentage(totalAttended, totalHeld),
    isEligible: isAttendanceEligible(totalAttended, totalHeld),
    safeBunks: calculateSafeBunks(totalAttended, totalHeld),
    classesNeeded: calculateClassesNeeded(totalAttended, totalHeld),
  };

  return {
    effectiveStart: startStr,
    effectiveEnd,
    windowValid,
    aggregate,
    subjectResults,
    historyBySubject,
  };
}

// ============================================================
// Database-Backed Report Loaders
// ============================================================

export async function loadAttendanceSnapshot(
  db: SQLiteDatabase,
  semesterStartOverride?: string
) {
  const today = formatDate(new Date());
  const [prefs, subjects, slots, examPeriods, manualAdjustments, exceptions] = await Promise.all([
    getPreferences(db),
    getAllSubjects(db),
    getAllSlots(db),
    getExamPeriods(db),
    getManualAdjustments(db),
    getExceptionsBetween(db, '0000-01-01', '9999-12-31'),
  ]);

  const semesterStart =
    semesterStartOverride !== undefined ? semesterStartOverride : prefs.semester_start;

  const report = computeAttendanceReport({
    semesterStart,
    semesterEnd: prefs.semester_end,
    todayStr: today,
    subjects,
    slots,
    exceptions,
    examPeriods,
    manualAdjustments,
  });
  return { prefs, report };
}

export async function loadAttendanceReport(
  db: SQLiteDatabase,
  semesterStartOverride?: string
): Promise<AttendanceReport> {
  const { report } = await loadAttendanceSnapshot(db, semesterStartOverride);
  return report;
}

export async function calculateAggregate(
  db: SQLiteDatabase,
  semesterStartOverride?: string
): Promise<AggregateResult> {
  const report = await loadAttendanceReport(db, semesterStartOverride);
  return report.aggregate;
}

export async function calculatePerSubject(
  db: SQLiteDatabase,
  semesterStartOverride?: string
): Promise<SubjectResult[]> {
  const report = await loadAttendanceReport(db, semesterStartOverride);
  return report.subjectResults;
}

export async function getSubjectAttendanceHistory(
  db: SQLiteDatabase,
  semesterStartOverride?: string
): Promise<Record<number, SubjectClassEntry[]>> {
  const report = await loadAttendanceReport(db, semesterStartOverride);
  return report.historyBySubject;
}

/**
 * Builds day-by-day class attendance entries per subject for direct unit callers.
 */
export function buildSubjectAttendanceHistory(
  semesterStart: string,
  slots: ScheduleSlotInput[],
  exceptions: DailyException[],
  examPeriods: ExamPeriod[],
  todayStr: string = formatDate(new Date()),
  manualAdjustments: ManualAdjustment[] = [],
  semesterEnd: string = ''
): Record<number, SubjectClassEntry[]> {
  const subjectIds = new Set<number>();
  for (const s of slots) subjectIds.add(s.subject_id);
  for (const a of manualAdjustments) subjectIds.add(a.subject_id);

  const syntheticSubjects: Subject[] = Array.from(subjectIds).map((id) => ({
    id,
    name: `Subject ${id}`,
    type: 'theory',
    manual_held_offset: 0,
    manual_attended_offset: 0,
  }));

  const report = computeAttendanceReport({
    semesterStart,
    semesterEnd,
    todayStr,
    subjects: syntheticSubjects,
    slots,
    exceptions,
    examPeriods,
    manualAdjustments,
  });

  return report.historyBySubject;
}

// ============================================================
// Today's stats (quick summary for dashboard)
// ============================================================

export interface TodayStats {
  totalClasses: number;
  attended: number;
  absent: number;
  cancelled: number;
}

export async function getTodayStats(
  db: SQLiteDatabase,
  dayOfWeek: string,
  todayDate: string
): Promise<TodayStats> {
  const [rawSlots, exceptions, examPeriods] = await Promise.all([
    db.getAllAsync<TimetableSlotWithSubject>(
      `SELECT ts.*, '' as subject_name, 'theory' as subject_type
       FROM TimetableSlots ts
       WHERE ts.day_of_week = ?
         AND (ts.effective_from IS NULL OR ts.effective_from <= ?)
         AND (ts.effective_to IS NULL OR ts.effective_to >= ?)
       ORDER BY COALESCE(ts.start_minute, 9999), ts.period_num, ts.id;`,
      [dayOfWeek, todayDate, todayDate]
    ),
    db.getAllAsync<DailyException>('SELECT * FROM DailyExceptions WHERE date = ?;', [todayDate]),
    db.getAllAsync<ExamPeriod>(
      'SELECT * FROM ExamPeriods WHERE start_date <= ? AND end_date >= ?;',
      [todayDate, todayDate]
    ),
  ]);

  if (examPeriods.length > 0) {
    return { totalClasses: 0, attended: 0, absent: 0, cancelled: 0 };
  }

  const slots = selectEligibleSlotsForDay(rawSlots, todayDate);

  const exceptionByClass = new Map<string, DailyException['status']>();
  const exceptionMap = new Map<string, DailyException['status']>();
  for (const ex of exceptions) {
    if (ex.class_id) exceptionByClass.set(ex.class_id, ex.status);
    else exceptionMap.set(`${ex.period_num}|${ex.subject_id}`, ex.status);
  }

  let attended = 0;
  let absent = 0;
  let cancelled = 0;
  for (const slot of slots) {
    const status =
      (slot.class_id ? exceptionByClass.get(slot.class_id) : undefined) ??
      (slot.period_num > 0 ? exceptionMap.get(`${slot.period_num}|${slot.subject_id}`) : undefined);
    if (status === 'absent') absent++;
    else if (status === 'cancelled') cancelled++;
    else attended++;
  }

  return { totalClasses: slots.length, attended, absent, cancelled };
}
