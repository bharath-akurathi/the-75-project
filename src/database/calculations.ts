/**
 * The 75 Project — Attendance Calculation Engine
 * Core 75% logic from SRS §3.1 and §4.4
 */

import type { SQLiteDatabase } from 'expo-sqlite';
import type {
  DailyException,
  ExamPeriod,
  ManualAdjustment,
  ManualAdjustmentActionType,
  TimetableSlotWithSubject,
} from './queries';
import { getManualAdjustments } from './queries';
import { formatDate, getDayOfWeek, getWeekdaysBetween, parseDate } from '@/utils/dateHelpers';

// ============================================================
// Types
// ============================================================

export interface AggregateResult {
  totalHeld: number;
  totalAttended: number;
  percentage: number;
  safeBunks: number;
  classesNeeded: number; // classes needed to reach 75% if below
}

export interface SubjectResult {
  subjectId: number;
  subjectName: string;
  held: number;
  attended: number;
  percentage: number;
  safeBunks: number;
  classesNeeded: number;
}

// ============================================================
// Safe-to-Skip Formula: ⌊attended / 0.75 - held⌋
// If negative, it means you need that many classes to reach 75%
// ============================================================

export function calculateSafeBunks(attended: number, held: number): number {
  if (held === 0) return 0;
  return Math.floor(attended / 0.75 - held);
}

export function calculateClassesNeeded(attended: number, held: number): number {
  if (held === 0) return 0;
  const percentage = attended / held;
  if (percentage >= 0.75) return 0;
  // Need x more classes where (attended + x) / (held + x) >= 0.75
  // attended + x >= 0.75 * (held + x)
  // x - 0.75x >= 0.75*held - attended
  // 0.25x >= 0.75*held - attended
  // x >= (0.75*held - attended) / 0.25
  return Math.ceil((0.75 * held - attended) / 0.25);
}

// ============================================================
// Aggregate Calculation
// ============================================================

export async function calculateAggregate(
  db: SQLiteDatabase,
  semesterStart: string
): Promise<AggregateResult> {
  const today = formatDate(new Date());

  // Get all slots to understand weekly schedule
  const allSlots = await db.getAllAsync<TimetableSlotWithSubject>(
    `SELECT ts.*, s.name as subject_name, s.type as subject_type
     FROM TimetableSlots ts
     JOIN Subjects s ON ts.subject_id = s.id;`
  );

  if (allSlots.length === 0) {
    const offsets = await db.getFirstAsync<{ h: number; a: number }>(
      'SELECT SUM(manual_held_offset) as h, SUM(manual_attended_offset) as a FROM Subjects;'
    );
    const manualHeld = offsets?.h || 0;
    const manualAttended = offsets?.a || 0;
    const percentage = manualHeld > 0 ? (manualAttended / manualHeld) * 100 : 100;
    return {
      totalHeld: manualHeld,
      totalAttended: manualAttended,
      percentage,
      safeBunks: calculateSafeBunks(manualAttended, manualHeld),
      classesNeeded: calculateClassesNeeded(manualAttended, manualHeld),
    };
  }

  // Count slots per day of week
  const slotsPerDay: Record<string, number> = {};
  for (const slot of allSlots) {
    slotsPerDay[slot.day_of_week] = (slotsPerDay[slot.day_of_week] || 0) + 1;
  }

  // Fetch exam periods
  const examPeriods = await db.getAllAsync<ExamPeriod>('SELECT * FROM ExamPeriods;');
  const excludeRanges = examPeriods.map(ep => ({
    start: parseDate(ep.start_date),
    end: parseDate(ep.end_date)
  }));

  // Calculate total held periods from semester start to today
  const daysBetween = getWeekdaysBetween(parseDate(semesterStart), parseDate(today), excludeRanges);
  let totalHeld = 0;
  for (const [day, count] of Object.entries(daysBetween)) {
    totalHeld += (slotsPerDay[day] || 0) * count;
  }

  // Subtract cancellations, count absences
  const exceptions = await db.getAllAsync<DailyException>(
    'SELECT * FROM DailyExceptions WHERE date >= ? AND date <= ?;',
    [semesterStart, today]
  );

  let cancellations = 0;
  let absences = 0;
  for (const ex of exceptions) {
    if (ex.status === 'cancelled') cancellations++;
    if (ex.status === 'absent') absences++;
  }

  // Get manual offsets
  const offsets = await db.getFirstAsync<{ h: number; a: number }>(
    'SELECT SUM(manual_held_offset) as h, SUM(manual_attended_offset) as a FROM Subjects;'
  );
  const manualHeld = offsets?.h || 0;
  const manualAttended = offsets?.a || 0;

  totalHeld = totalHeld - cancellations + manualHeld;
  const totalAttended = totalHeld - manualHeld - absences + manualAttended;
  const percentage = totalHeld > 0 ? (totalAttended / totalHeld) * 100 : 100;
  const safeBunks = calculateSafeBunks(totalAttended, totalHeld);
  const classesNeeded = calculateClassesNeeded(totalAttended, totalHeld);

  return { totalHeld, totalAttended, percentage, safeBunks, classesNeeded };
}

// ============================================================
// Per-Subject Calculation
// ============================================================

export async function calculatePerSubject(
  db: SQLiteDatabase,
  semesterStart: string
): Promise<SubjectResult[]> {
  const today = formatDate(new Date());

  // Get all subjects
  const subjects = await db.getAllAsync<{ id: number; name: string; manual_held_offset: number; manual_attended_offset: number }>(
    'SELECT id, name, manual_held_offset, manual_attended_offset FROM Subjects ORDER BY name;'
  );

  if (subjects.length === 0) return [];

  // Get slots grouped by subject
  const allSlots = await db.getAllAsync<{ subject_id: number; day_of_week: string }>(
    'SELECT subject_id, day_of_week FROM TimetableSlots;'
  );

  // Count slots per subject per day
  const subjectDaySlots: Record<number, Record<string, number>> = {};
  for (const slot of allSlots) {
    if (!subjectDaySlots[slot.subject_id]) subjectDaySlots[slot.subject_id] = {};
    subjectDaySlots[slot.subject_id][slot.day_of_week] =
      (subjectDaySlots[slot.subject_id][slot.day_of_week] || 0) + 1;
  }

  // Fetch exam periods
  const examPeriods = await db.getAllAsync<ExamPeriod>('SELECT * FROM ExamPeriods;');
  const excludeRanges = examPeriods.map(ep => ({
    start: parseDate(ep.start_date),
    end: parseDate(ep.end_date)
  }));

  // Day counts
  const daysBetween = getWeekdaysBetween(parseDate(semesterStart), parseDate(today), excludeRanges);

  // Get all exceptions
  const exceptions = await db.getAllAsync<DailyException>(
    'SELECT * FROM DailyExceptions WHERE date >= ? AND date <= ?;',
    [semesterStart, today]
  );

  // Group exceptions by subject
  const exBySubject: Record<number, { absences: number; cancellations: number }> = {};
  for (const ex of exceptions) {
    if (!exBySubject[ex.subject_id]) exBySubject[ex.subject_id] = { absences: 0, cancellations: 0 };
    if (ex.status === 'absent') exBySubject[ex.subject_id].absences++;
    if (ex.status === 'cancelled') exBySubject[ex.subject_id].cancellations++;
  }

  // Calculate per subject
  const results: SubjectResult[] = [];
  for (const subject of subjects) {
    const daySlots = subjectDaySlots[subject.id] || {};
    let held = 0;
    for (const [day, count] of Object.entries(daysBetween)) {
      held += (daySlots[day] || 0) * count;
    }

    const subEx = exBySubject[subject.id] || { absences: 0, cancellations: 0 };
    held = held - subEx.cancellations + subject.manual_held_offset;
    const attended = held - subject.manual_held_offset - subEx.absences + subject.manual_attended_offset;
    const percentage = held > 0 ? (attended / held) * 100 : 100;
    const safeBunks = calculateSafeBunks(attended, held);
    const classesNeeded = calculateClassesNeeded(attended, held);

    results.push({
      subjectId: subject.id,
      subjectName: subject.name,
      held,
      attended,
      percentage,
      safeBunks,
      classesNeeded,
    });
  }

  // Sort by danger (lowest percentage first)
  results.sort((a, b) => a.percentage - b.percentage);

  return results;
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
  const slots = await db.getAllAsync<{ id: number }>(
    'SELECT id FROM TimetableSlots WHERE day_of_week = ?;',
    [dayOfWeek]
  );

  const exceptions = await db.getAllAsync<DailyException>(
    'SELECT * FROM DailyExceptions WHERE date = ?;',
    [todayDate]
  );

  let absent = 0;
  let cancelled = 0;
  for (const ex of exceptions) {
    if (ex.status === 'absent') absent++;
    if (ex.status === 'cancelled') cancelled++;
  }

  const totalClasses = slots.length;
  const attended = totalClasses - absent - cancelled;

  return { totalClasses, attended, absent, cancelled };
}

// ============================================================
// Per-Subject Attendance History
// ============================================================

export type ClassAttendanceStatus = 'attended' | 'absent' | 'cancelled';

export interface ManualAdjustmentMeta {
  status: ClassAttendanceStatus;
  shortLabel: string;
  description: string;
}

export const MANUAL_ADJUSTMENT_META: Record<ManualAdjustmentActionType, ManualAdjustmentMeta> = {
  add_held_attended: {
    status: 'attended',
    shortLabel: 'Extra · Attended',
    description: 'Added Held (Attended)',
  },
  add_held_absent: {
    status: 'absent',
    shortLabel: 'Extra · Absent',
    description: 'Added Held (Absent)',
  },
  remove_held_attended: {
    status: 'cancelled',
    shortLabel: 'Removed (Was Attended)',
    description: 'Removed Held (Was Attended)',
  },
  remove_held_absent: {
    status: 'cancelled',
    shortLabel: 'Removed (Was Absent)',
    description: 'Removed Held (Was Absent)',
  },
  add_attended: {
    status: 'attended',
    shortLabel: '+1 Attended',
    description: 'Added Attended',
  },
  remove_attended: {
    status: 'absent',
    shortLabel: '-1 Attended',
    description: 'Removed Attended',
  },
};

export interface SubjectClassEntry {
  date: string;
  dayOfWeek: string;
  periodNum: number;
  startTime?: string;
  endTime?: string;
  status: ClassAttendanceStatus;
  source?: 'scheduled' | 'manual';
  adjustmentId?: number;
  heldDelta?: number;
  attendedDelta?: number;
  actionType?: ManualAdjustmentActionType;
  actionLabel?: string;
  note?: string | null;
}

export interface ScheduleSlotInput {
  subject_id: number;
  day_of_week: string;
  period_num: number;
  start_time?: string;
  end_time?: string;
}

const MAX_HISTORY_DAYS = 1000;

/**
 * Builds day-by-day class attendance entries per subject from semesterStart up to todayStr
 * (excluding Sundays and exam periods), merged with any dated manual adjustments.
 */
export function buildSubjectAttendanceHistory(
  semesterStart: string,
  slots: ScheduleSlotInput[],
  exceptions: DailyException[],
  examPeriods: ExamPeriod[],
  todayStr: string = formatDate(new Date()),
  manualAdjustments: ManualAdjustment[] = []
): Record<number, SubjectClassEntry[]> {
  const historyBySubject: Record<number, SubjectClassEntry[]> = {};

  if (semesterStart && slots.length > 0) {
    const start = parseDate(semesterStart);
    const end = parseDate(todayStr);
    if (!isNaN(start.getTime()) && !isNaN(end.getTime())) {
      start.setHours(0, 0, 0, 0);
      end.setHours(0, 0, 0, 0);

      if (start <= end) {
        const slotsByDay: Record<string, ScheduleSlotInput[]> = {};
        for (const slot of slots) {
          if (!slotsByDay[slot.day_of_week]) slotsByDay[slot.day_of_week] = [];
          slotsByDay[slot.day_of_week].push(slot);
        }
        for (const daySlots of Object.values(slotsByDay)) {
          daySlots.sort((a, b) => a.period_num - b.period_num);
        }

        const exceptionMap = new Map<string, DailyException['status']>();
        for (const ex of exceptions) {
          exceptionMap.set(`${ex.date}|${ex.period_num}|${ex.subject_id}`, ex.status);
        }

        const normalizedExams = examPeriods.map((ep) => {
          const s = parseDate(ep.start_date);
          s.setHours(0, 0, 0, 0);
          const e = parseDate(ep.end_date);
          e.setHours(0, 0, 0, 0);
          return { start: s, end: e };
        });

        const current = new Date(end);
        let steps = 0;

        while (current >= start && steps < MAX_HISTORY_DAYS) {
          steps++;
          const dayOfWeek = getDayOfWeek(current);
          const isExamDay = normalizedExams.some(
            (ex) => current >= ex.start && current <= ex.end
          );

          if (dayOfWeek !== 'Sunday' && !isExamDay) {
            const daySlots = slotsByDay[dayOfWeek];
            if (daySlots && daySlots.length > 0) {
              const dateStr = formatDate(current);
              for (const slot of daySlots) {
                const exStatus = exceptionMap.get(`${dateStr}|${slot.period_num}|${slot.subject_id}`);
                const status: ClassAttendanceStatus = exStatus ?? 'attended';
                if (!historyBySubject[slot.subject_id]) {
                  historyBySubject[slot.subject_id] = [];
                }
                historyBySubject[slot.subject_id].push({
                  date: dateStr,
                  dayOfWeek,
                  periodNum: slot.period_num,
                  startTime: slot.start_time,
                  endTime: slot.end_time,
                  status,
                });
              }
            }
          }

          current.setDate(current.getDate() - 1);
        }
      }
    }
  }

  for (const adj of manualAdjustments) {
    const adjDate = parseDate(adj.date);
    if (isNaN(adjDate.getTime())) continue;
    const meta = MANUAL_ADJUSTMENT_META[adj.action_type];
    if (!historyBySubject[adj.subject_id]) {
      historyBySubject[adj.subject_id] = [];
    }
    historyBySubject[adj.subject_id].push({
      date: adj.date,
      dayOfWeek: getDayOfWeek(adjDate),
      periodNum: 0,
      status: meta.status,
      source: 'manual',
      adjustmentId: adj.id,
      heldDelta: adj.held_delta,
      attendedDelta: adj.attended_delta,
      actionType: adj.action_type,
      actionLabel: meta.description,
      note: adj.note,
    });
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

  return historyBySubject;
}

/**
 * Fetches scheduled slots, exam periods, exceptions, and manual adjustments for per-subject class logs.
 */
export async function getSubjectAttendanceHistory(
  db: SQLiteDatabase,
  semesterStart: string
): Promise<Record<number, SubjectClassEntry[]>> {
  const today = formatDate(new Date());
  const manualAdjustments = await getManualAdjustments(db);

  if (!semesterStart) {
    return buildSubjectAttendanceHistory('', [], [], [], today, manualAdjustments);
  }

  const [slots, examPeriods, exceptions] = await Promise.all([
    db.getAllAsync<ScheduleSlotInput>(
      `SELECT ts.subject_id, ts.day_of_week, ts.period_num, pt.start_time, pt.end_time
       FROM TimetableSlots ts
       LEFT JOIN PeriodTimings pt ON ts.period_num = pt.period_num
       ORDER BY ts.period_num ASC;`
    ),
    db.getAllAsync<ExamPeriod>('SELECT * FROM ExamPeriods;'),
    db.getAllAsync<DailyException>(
      'SELECT * FROM DailyExceptions WHERE date >= ? AND date <= ?;',
      [semesterStart, today]
    ),
  ]);

  return buildSubjectAttendanceHistory(
    semesterStart,
    slots,
    exceptions,
    examPeriods,
    today,
    manualAdjustments
  );
}
