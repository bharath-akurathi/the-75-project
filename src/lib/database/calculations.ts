/**
 * The 75 Project — Unified Attendance Calculation Engine (v3)
 * Single calculation path for eligible scheduled occurrences, extra class overrides,
 * exam/holiday exclusions, dated manual adjustments, legacy offsets, logs, heatmaps,
 * and integer-exact 75% eligibility/rounding.
 */

import type { SQLiteDatabase } from 'expo-sqlite';
import {
  getAllSlots,
  getAllSubjects,
  getExamPeriods,
  getExceptionsBetween,
  getExtraOverridesBetween,
  getManualAdjustments,
  getPreferences,
  getSlotsForDay,
  getExceptionsForDate,
  type DailyException,
  type ExamPeriod,
  type ExtraClassRecord,
  type ManualAdjustment,
  type ManualAdjustmentActionType,
  type Subject,
} from './queries';
import {
  formatDate,
  getDayOfWeek,
  getEffectiveEndDateStr,
  parseDate,
} from '@/utils/dateHelpers';
import { selectEligibleSlotsForDay } from './slotEligibility';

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
  subjectId: string;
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
  startTime?: string;
  endTime?: string;
  status: ClassAttendanceStatus;
  source: 'scheduled' | 'manual' | 'extra';
  countsAsClassSession: boolean;
  adjustmentId?: string;
  heldDelta?: number;
  attendedDelta?: number;
  actionType?: ManualAdjustmentActionType;
  actionLabel?: string;
  note?: string | null;
}

export interface ScheduleSlotInput {
  id?: string;
  subject_id: string;
  day_of_week: string;
  period_num: number;
  end_period_num?: number | null;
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
  manualAdjustments?: ManualAdjustment[];
  extraClasses?: ExtraClassRecord[];
}

export interface DailyAttendanceSummary {
  held: number;
  attended: number;
}

export interface AttendanceReport {
  effectiveStart: string;
  effectiveEnd: string;
  windowValid: boolean;
  aggregate: AggregateResult;
  subjectResults: SubjectResult[];
  historyBySubject: Record<string, SubjectClassEntry[]>;
  dailyTotals: Record<string, DailyAttendanceSummary>;
}

// ============================================================
// Pure Unified Report Computation (A1–A5, B2–B3, Historical Bug 1–2)
// ============================================================

export function computeAttendanceReport({
  semesterStart,
  semesterEnd,
  todayStr = formatDate(new Date()),
  subjects,
  slots,
  exceptions,
  examPeriods,
  manualAdjustments = [],
  extraClasses = [],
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
    string,
    {
      rawHeld: number;
      rawAttended: number;
      datedHeldDelta: number;
      datedAttendedDelta: number;
    }
  >();

  for (const subject of subjects) {
    accumulators.set(subject.id, {
      rawHeld: subject.manual_held_offset ?? 0,
      rawAttended: subject.manual_attended_offset ?? 0,
      datedHeldDelta: 0,
      datedAttendedDelta: 0,
    });
  }

  const historyBySubject: Record<string, SubjectClassEntry[]> = {};
  const dailyTotals: Record<string, DailyAttendanceSummary> = {};

  if (windowValid && startDate) {
    startDate.setHours(0, 0, 0, 0);
    endDate.setHours(0, 0, 0, 0);

    const slotsByDay: Record<string, ScheduleSlotInput[]> = {};
    for (const slot of slots) {
      if (!slotsByDay[slot.day_of_week]) slotsByDay[slot.day_of_week] = [];
      slotsByDay[slot.day_of_week].push(slot);
    }

    const extrasByDate = new Map<string, ExtraClassRecord[]>();
    for (const extra of extraClasses) {
      if (!subjectById.has(extra.subject_id)) continue;
      const list = extrasByDate.get(extra.date) ?? [];
      list.push(extra);
      extrasByDate.set(extra.date, list);
    }

    const exceptionMap = new Map<string, DailyException['status']>();
    for (const ex of exceptions) {
      exceptionMap.set(`${ex.date}|${ex.period_num}|${ex.subject_id}`, ex.status);
    }

    const current = new Date(endDate);
    while (current >= startDate) {
      const dateStr = formatDate(current);
      const dayOfWeek = getDayOfWeek(current);
      const isCalendarBlocked = examPeriods.some(
        (ep) => dateStr >= ep.start_date && dateStr <= ep.end_date
      );

      let dayHeld = 0;
      let dayAttended = 0;

      if (dayOfWeek !== 'Sunday' && !isCalendarBlocked) {
        const daySlots = (slotsByDay[dayOfWeek] ?? []).filter((slot) =>
          subjectById.has(slot.subject_id)
        );
        const eligibleSlots = selectEligibleSlotsForDay(daySlots, dateStr);

        for (const slot of eligibleSlots) {
          const exStatus = exceptionMap.get(`${dateStr}|${slot.period_num}|${slot.subject_id}`);
          const status: ClassAttendanceStatus =
            exStatus === 'absent'
              ? 'absent'
              : exStatus === 'cancelled'
                ? 'cancelled'
                : 'attended';
          const acc = accumulators.get(slot.subject_id)!;

          if (status === 'attended') {
            acc.rawHeld += 1;
            acc.rawAttended += 1;
            dayHeld += 1;
            dayAttended += 1;
          } else if (status === 'absent') {
            acc.rawHeld += 1;
            dayHeld += 1;
          }

          if (!historyBySubject[slot.subject_id]) {
            historyBySubject[slot.subject_id] = [];
          }
          historyBySubject[slot.subject_id].push({
            date: dateStr,
            dayOfWeek,
            periodNum: slot.period_num,
            endPeriodNum: slot.end_period_num ?? null,
            startTime: slot.start_time,
            endTime: slot.end_time,
            status,
            source: 'scheduled',
            countsAsClassSession: true,
          });
        }
      }

      // Include one-off Extra Class overrides on this date inside the semester window
      const dayExtras = extrasByDate.get(dateStr) ?? [];
      for (const extra of dayExtras) {
        const exStatus = exceptionMap.get(`${dateStr}|${extra.period_num}|${extra.subject_id}`);
        const status: ClassAttendanceStatus =
          exStatus === 'absent'
            ? 'absent'
            : exStatus === 'cancelled'
              ? 'cancelled'
              : 'attended';
        const acc = accumulators.get(extra.subject_id)!;

        if (status === 'attended') {
          acc.rawHeld += 1;
          acc.rawAttended += 1;
          dayHeld += 1;
          dayAttended += 1;
        } else if (status === 'absent') {
          acc.rawHeld += 1;
          dayHeld += 1;
        }

        if (!historyBySubject[extra.subject_id]) {
          historyBySubject[extra.subject_id] = [];
        }
        historyBySubject[extra.subject_id].push({
          date: dateStr,
          dayOfWeek,
          periodNum: extra.period_num,
          endPeriodNum: null,
          status,
          source: 'extra',
          countsAsClassSession: true,
          actionLabel: 'Extra Class',
        });
      }

      dailyTotals[dateStr] = { held: dayHeld, attended: dayAttended };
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
      if (!meta) continue;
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
    dailyTotals,
  };
}

// ============================================================
// Database-Backed Report Loaders
// ============================================================

export async function loadAttendanceReport(
  db: SQLiteDatabase,
  semesterStartOverride?: string
): Promise<AttendanceReport> {
  const today = formatDate(new Date());
  const [prefs, subjects, slots, examPeriods, manualAdjustments, exceptions, extraClasses] =
    await Promise.all([
      getPreferences(db),
      getAllSubjects(db),
      getAllSlots(db),
      getExamPeriods(db),
      getManualAdjustments(db),
      getExceptionsBetween(db, '0000-01-01', '9999-12-31'),
      getExtraOverridesBetween(db, '0000-01-01', '9999-12-31'),
    ]);

  const semesterStart =
    semesterStartOverride !== undefined ? semesterStartOverride : prefs.semester_start;

  return computeAttendanceReport({
    semesterStart,
    semesterEnd: prefs.semester_end,
    todayStr: today,
    subjects,
    slots,
    exceptions,
    examPeriods,
    manualAdjustments,
    extraClasses,
  });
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
): Promise<Record<string, SubjectClassEntry[]>> {
  const report = await loadAttendanceReport(db, semesterStartOverride);
  return report.historyBySubject;
}

export function buildSubjectAttendanceHistory(
  semesterStart: string,
  slots: ScheduleSlotInput[],
  exceptions: DailyException[],
  examPeriods: ExamPeriod[],
  todayStr: string = formatDate(new Date()),
  manualAdjustments: ManualAdjustment[] = [],
  semesterEnd: string = ''
): Record<string, SubjectClassEntry[]> {
  const subjectIds = new Set<string>();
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
// Today's Stats & 5-Week Calendar Heatmap (Single-Pass Derived)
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
  const [prefs, examPeriods, slots, exceptions] = await Promise.all([
    getPreferences(db),
    getExamPeriods(db),
    getSlotsForDay(db, dayOfWeek, todayDate),
    getExceptionsForDate(db, todayDate),
  ]);

  const effectiveEnd = getEffectiveEndDateStr(prefs.semester_end, formatDate(new Date()));
  const outsideWindow =
    !prefs.semester_start || todayDate < prefs.semester_start || todayDate > effectiveEnd;
  const blocked = examPeriods.some(
    (ep) => todayDate >= ep.start_date && todayDate <= ep.end_date
  );

  if (outsideWindow || dayOfWeek === 'Sunday' || blocked) {
    return { totalClasses: 0, attended: 0, absent: 0, cancelled: 0 };
  }

  const exceptionMap = new Map<string, DailyException['status']>();
  for (const ex of exceptions) {
    exceptionMap.set(`${ex.period_num}|${ex.subject_id}`, ex.status);
  }

  let attended = 0;
  let absent = 0;
  let cancelled = 0;
  for (const slot of slots) {
    const status = exceptionMap.get(`${slot.period_num}|${slot.subject_id}`);
    if (status === 'absent') absent++;
    else if (status === 'cancelled') cancelled++;
    else attended++;
  }

  return { totalClasses: slots.length, attended, absent, cancelled };
}

export interface HeatmapDay {
  date: string;
  intensity: number; // 0: no classes / blocked, 1: 0-25%, 2: 25-50%, 3: 50-75%, 4: >=75%
}

export async function getHeatmapData(
  db: SQLiteDatabase,
  semesterStart: string,
  daysCount: number = 35
): Promise<HeatmapDay[]> {
  const report = await loadAttendanceReport(db, semesterStart);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const results: HeatmapDay[] = [];
  for (let i = daysCount - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const dateStr = formatDate(d);
    const summary = report.dailyTotals[dateStr];

    if (!summary || summary.held === 0) {
      results.push({ date: dateStr, intensity: 0 });
      continue;
    }

    const ratio = (summary.attended / summary.held) * 100;
    let intensity = 1;
    if (isAttendanceEligible(summary.attended, summary.held)) intensity = 4;
    else if (ratio >= 50) intensity = 3;
    else if (ratio >= 25) intensity = 2;

    results.push({ date: dateStr, intensity });
  }

  return results;
}
