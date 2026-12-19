/**
 * The 75 Project — Pure CSV Export Builders
 * Formats subject attendance summaries, complete per-subject class logs, and full database snapshots into RFC 4180 CSV.
 */

import {
  MANUAL_ADJUSTMENT_META,
  calculateClassesNeeded,
  calculateSafeBunks,
  formatAttendanceCsvPercentage,
  type SubjectClassEntry,
  type SubjectResult,
} from '@/database/calculations';
import type {
  DailyException,
  ExamPeriod,
  ManualAdjustment,
  PeriodTiming,
  Subject,
  SubjectAlias,
  TimetableSlotWithSubject,
  UserPreferences,
} from '@/database/queries';
import { getDayOfWeek, parseDate } from '@/utils/dateHelpers';
import { minutesToClockTime, parseClockTimeToMinutes } from '@/utils/timeHelpers';

export interface AttendanceLogCsvRow extends SubjectClassEntry {
  subjectId: number;
  subjectName: string;
  subjectType?: Subject['type'];
}

export interface FullAppDataSnapshot {
  exportedAt: string;
  preferences: UserPreferences;
  subjects: Subject[];
  subjectStats: SubjectResult[];
  periodTimings: PeriodTiming[];
  periodTimingTemplates?: PeriodTiming[];
  subjectAliases?: SubjectAlias[];
  slots: TimetableSlotWithSubject[];
  examPeriods: ExamPeriod[];
  exceptions: DailyException[];
  manualAdjustments?: ManualAdjustment[];
  attendanceLog: AttendanceLogCsvRow[];
}

interface ResolvedSubjectCsvRow {
  id: number;
  name: string;
  type: Subject['type'];
  held: number;
  attended: number;
  missed: number;
  percentage: string;
  safeBunks: number;
  classesNeeded: number;
  manualHeldOffset: number;
  manualAttendedOffset: number;
}

/**
 * Escapes a single CSV cell according to RFC 4180.
 */
export function escapeCsvField(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Formats an array of cell values into a single CSV line.
 */
export function toCsvRow(fields: Array<string | number | boolean | null | undefined>): string {
  return fields.map(escapeCsvField).join(',');
}

function resolveSubjectRows(
  subjects: Subject[],
  stats: SubjectResult[]
): ResolvedSubjectCsvRow[] {
  const statsById = new Map(stats.map((s) => [s.subjectId, s]));

  return subjects.map((subject) => {
    const stat = statsById.get(subject.id);
    const held = stat ? stat.held : subject.manual_held_offset;
    const attended = stat ? stat.attended : subject.manual_attended_offset;
    const missed = held - attended;
    const percentage = formatAttendanceCsvPercentage(attended, held);
    const safeBunks = stat ? stat.safeBunks : calculateSafeBunks(attended, held);
    const classesNeeded = stat ? stat.classesNeeded : calculateClassesNeeded(attended, held);
    const manualHeldOffset =
      stat?.datedHeldDelta !== undefined
        ? (stat.legacyHeldOffset ?? subject.manual_held_offset) + stat.datedHeldDelta
        : subject.manual_held_offset;
    const manualAttendedOffset =
      stat?.datedAttendedDelta !== undefined
        ? (stat.legacyAttendedOffset ?? subject.manual_attended_offset) + stat.datedAttendedDelta
        : subject.manual_attended_offset;

    return {
      id: subject.id,
      name: subject.name,
      type: subject.type,
      held,
      attended,
      missed,
      percentage,
      safeBunks,
      classesNeeded,
      manualHeldOffset,
      manualAttendedOffset,
    };
  });
}

function buildOverallSummaryRow(rows: ResolvedSubjectCsvRow[]): ResolvedSubjectCsvRow {
  const held = rows.reduce((acc, row) => acc + row.held, 0);
  const attended = rows.reduce((acc, row) => acc + row.attended, 0);
  const missed = held - attended;

  return {
    id: 0,
    name: 'OVERALL (Aggregate)',
    type: 'theory',
    held,
    attended,
    missed,
    percentage: formatAttendanceCsvPercentage(attended, held),
    safeBunks: calculateSafeBunks(attended, held),
    classesNeeded: calculateClassesNeeded(attended, held),
    manualHeldOffset: rows.reduce((acc, row) => acc + row.manualHeldOffset, 0),
    manualAttendedOffset: rows.reduce((acc, row) => acc + row.manualAttendedOffset, 0),
  };
}

function appendSubjectsSummarySection(
  lines: string[],
  subjects: Subject[],
  stats: SubjectResult[],
  includeOverallRow: boolean
): void {
  const rows = resolveSubjectRows(subjects, stats);
  lines.push(
    toCsvRow(['## SUBJECTS SUMMARY']),
    toCsvRow([
      'Subject ID',
      'Subject',
      'Type',
      'Held',
      'Attended',
      'Missed',
      'Percentage (%)',
      'Safe Bunks',
      'Classes Needed',
      'Manual Held Offset',
      'Manual Attended Offset',
    ])
  );

  for (const row of rows) {
    lines.push(
      toCsvRow([
        row.id,
        row.name,
        row.type,
        row.held,
        row.attended,
        row.missed,
        row.percentage,
        row.safeBunks,
        row.classesNeeded,
        row.manualHeldOffset,
        row.manualAttendedOffset,
      ])
    );
  }

  if (includeOverallRow) {
    const overall = buildOverallSummaryRow(rows);
    lines.push(
      toCsvRow([
        '',
        overall.name,
        '',
        overall.held,
        overall.attended,
        overall.missed,
        overall.percentage,
        overall.safeBunks,
        overall.classesNeeded,
        overall.manualHeldOffset,
        overall.manualAttendedOffset,
      ])
    );
  }
}

function appendAttendanceLogSection(
  lines: string[],
  attendanceLog: AttendanceLogCsvRow[],
  subjectTypesById?: Map<number, Subject['type']>
): void {
  lines.push(
    toCsvRow(['## CLASS ATTENDANCE LOG']),
    toCsvRow([
      'Subject ID',
      'Subject',
      'Type',
      'Date',
      'Day of Week',
      'Period Number',
      'Start Time',
      'End Time',
      'Status',
    ])
  );

  for (const entry of attendanceLog) {
    const isManual = entry.source === 'manual';
    const periodLabel = isManual
      ? 'Manual'
      : entry.endPeriodNum && entry.endPeriodNum > entry.periodNum
        ? `${entry.periodNum}-${entry.endPeriodNum}`
        : entry.periodNum;
    lines.push(
      toCsvRow([
        entry.subjectId,
        entry.subjectName,
        entry.subjectType ?? subjectTypesById?.get(entry.subjectId) ?? '',
        entry.date,
        entry.dayOfWeek,
        periodLabel,
        entry.startTime ?? '',
        entry.endTime ?? '',
        isManual ? (entry.actionLabel ?? entry.status) : entry.status,
      ])
    );
  }
}

function appendManualAdjustmentsSection(
  lines: string[],
  manualAdjustments: ManualAdjustment[],
  subjects: Subject[]
): void {
  const subjectById = new Map(subjects.map((s) => [s.id, s]));
  const sorted = [...manualAdjustments].sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return b.id - a.id;
  });

  lines.push(
    toCsvRow(['## MANUAL ADJUSTMENTS']),
    toCsvRow([
      'Adjustment ID',
      'Subject ID',
      'Subject',
      'Type',
      'Date',
      'Day of Week',
      'Action',
      'Held Delta',
      'Attended Delta',
      'Note',
    ])
  );

  for (const adj of sorted) {
    const subject = subjectById.get(adj.subject_id);
    const parsedDate = parseDate(adj.date);
    const dayOfWeek = !isNaN(parsedDate.getTime()) ? getDayOfWeek(parsedDate) : '';
    const actionLabel = MANUAL_ADJUSTMENT_META[adj.action_type]?.description ?? adj.action_type;

    lines.push(
      toCsvRow([
        adj.id,
        adj.subject_id,
        subject?.name ?? `Subject ${adj.subject_id}`,
        subject?.type ?? '',
        adj.date,
        dayOfWeek,
        actionLabel,
        adj.held_delta,
        adj.attended_delta,
        adj.note ?? '',
      ])
    );
  }
}

/**
 * Builds a CSV export with current attendance metrics for all subjects plus their complete class history.
 */
export function buildSubjectsSummaryCsv(
  subjects: Subject[],
  stats: SubjectResult[],
  attendanceLog: AttendanceLogCsvRow[] = [],
  manualAdjustments: ManualAdjustment[] = []
): string {
  const lines: string[] = [];
  const subjectTypesById = new Map(subjects.map((s) => [s.id, s.type]));

  appendSubjectsSummarySection(lines, subjects, stats, true);
  lines.push('');
  appendAttendanceLogSection(lines, attendanceLog, subjectTypesById);

  if (manualAdjustments.length > 0) {
    lines.push('');
    appendManualAdjustmentsSection(lines, manualAdjustments, subjects);
  }

  return lines.join('\r\n');
}

/**
 * Builds a CSV export for a single subject's summary metrics and its complete class attendance log.
 */
export function buildSingleSubjectCsv(
  subject: Subject,
  stat: SubjectResult | undefined,
  entries: SubjectClassEntry[],
  manualAdjustments: ManualAdjustment[] = []
): string {
  const lines: string[] = [];
  const attendanceLog: AttendanceLogCsvRow[] = entries.map((entry) => ({
    ...entry,
    subjectId: subject.id,
    subjectName: subject.name,
    subjectType: subject.type,
  }));

  appendSubjectsSummarySection(lines, [subject], stat ? [stat] : [], false);
  lines.push('');
  appendAttendanceLogSection(lines, attendanceLog);

  if (manualAdjustments.length > 0) {
    lines.push('');
    appendManualAdjustmentsSection(lines, manualAdjustments, [subject]);
  }

  return lines.join('\r\n');
}

/**
 * Builds a complete CSV export covering preferences, subjects, timings, timetable, exams, exceptions, and class log.
 */
export function buildEntireDataCsv(snapshot: FullAppDataSnapshot): string {
  const subjectNameById = new Map(snapshot.subjects.map((s) => [s.id, s.name]));
  const subjectTypesById = new Map(snapshot.subjects.map((s) => [s.id, s.type]));

  const lines: string[] = [
    toCsvRow(['## PREFERENCES']),
    toCsvRow([
      'Exported At',
      'Calculation Mode',
      'Semester Start',
      'Semester End',
      'Onboarding Complete',
    ]),
    toCsvRow([
      snapshot.exportedAt,
      snapshot.preferences.calculation_mode,
      snapshot.preferences.semester_start,
      snapshot.preferences.semester_end,
      snapshot.preferences.onboarding_complete === 1 ? 'yes' : 'no',
    ]),
    '',
  ];

  appendSubjectsSummarySection(lines, snapshot.subjects, snapshot.subjectStats, true);

  lines.push(
    '',
    toCsvRow(['## PERIOD TIMINGS']),
    toCsvRow(['Period Number', 'Start Time', 'End Time'])
  );
  for (const timing of snapshot.periodTimings) {
    lines.push(toCsvRow([timing.period_num, timing.start_time, timing.end_time]));
  }

  const timingTemplates = snapshot.periodTimingTemplates ?? snapshot.periodTimings;
  lines.push(
    '',
    toCsvRow(['## PERIOD TIMING TEMPLATES']),
    toCsvRow([
      'Template ID',
      'Day of Week',
      'Period Number',
      'Start Time',
      'End Time',
      'Start Minute',
      'End Minute',
    ])
  );
  for (const timing of timingTemplates) {
    const startMin =
      timing.start_minute ?? parseClockTimeToMinutes(timing.start_time, false);
    const endMin =
      timing.end_minute ?? parseClockTimeToMinutes(timing.end_time, true);
    lines.push(
      toCsvRow([
        timing.id,
        timing.day_of_week ?? '',
        timing.period_num,
        timing.start_time,
        timing.end_time,
        startMin ?? '',
        endMin ?? '',
      ])
    );
  }

  lines.push(
    '',
    toCsvRow(['## SUBJECT ALIASES']),
    toCsvRow(['Alias ID', 'Normalized Alias', 'Subject ID', 'Subject Name', 'Subject Type', 'Created At'])
  );
  for (const alias of snapshot.subjectAliases ?? []) {
    lines.push(
      toCsvRow([
        alias.id,
        alias.alias_normalized,
        alias.subject_id,
        subjectNameById.get(alias.subject_id) ?? '',
        subjectTypesById.get(alias.subject_id) ?? '',
        alias.created_at,
      ])
    );
  }

  lines.push(
    '',
    toCsvRow(['## TIMETABLE SLOTS']),
    toCsvRow([
      'Slot ID',
      'Day of Week',
      'Period Number',
      'End Period Number',
      'Subject ID',
      'Subject Name',
      'Subject Type',
      'Effective From',
      'Effective To',
    ])
  );
  for (const slot of snapshot.slots) {
    lines.push(
      toCsvRow([
        slot.id,
        slot.day_of_week,
        slot.period_num,
        slot.end_period_num ?? '',
        slot.subject_id,
        slot.subject_name,
        slot.subject_type,
        slot.effective_from ?? '',
        slot.effective_to ?? '',
      ])
    );
  }

  lines.push(
    '',
    toCsvRow(['## SCHEDULE REVISIONS']),
    toCsvRow([
      'Class ID',
      'Slot ID',
      'Day of Week',
      'Start Time',
      'End Time',
      'Units',
      'Subject ID',
      'Subject Name',
      'Subject Type',
      'Effective From',
      'Effective To',
      'Needs Resolution',
    ])
  );
  for (const slot of snapshot.slots) {
    lines.push(
      toCsvRow([
        slot.class_id ?? `legacy_${slot.id}`,
        slot.id,
        slot.day_of_week,
        slot.start_time ?? '',
        slot.end_time ?? '',
        slot.attendance_units ?? 1,
        slot.subject_id,
        slot.subject_name,
        slot.subject_type,
        slot.effective_from ?? '',
        slot.effective_to ?? '',
        slot.needs_resolution ?? 0,
      ])
    );
  }

  lines.push(
    '',
    toCsvRow(['## EXAM PERIODS']),
    toCsvRow(['Exam ID', 'Name', 'Start Date', 'End Date'])
  );
  for (const exam of snapshot.examPeriods) {
    lines.push(toCsvRow([exam.id, exam.name, exam.start_date, exam.end_date]));
  }

  lines.push(
    '',
    toCsvRow(['## DAILY EXCEPTIONS']),
    toCsvRow(['Exception ID', 'Date', 'Period Number', 'Subject ID', 'Subject Name', 'Status'])
  );
  for (const ex of snapshot.exceptions) {
    lines.push(
      toCsvRow([
        ex.id,
        ex.date,
        ex.period_num,
        ex.subject_id,
        subjectNameById.get(ex.subject_id) ?? '',
        ex.status,
      ])
    );
  }

  lines.push(
    '',
    toCsvRow(['## DAILY EXCEPTION DETAILS']),
    toCsvRow([
      'Exception ID',
      'Class ID',
      'Date',
      'Period Number',
      'Start Time',
      'End Time',
      'Start Minute',
      'End Minute',
      'Units',
      'Subject ID',
      'Subject Name',
      'Status',
    ])
  );
  for (const ex of snapshot.exceptions) {
    lines.push(
      toCsvRow([
        ex.id,
        ex.class_id ?? '',
        ex.date,
        ex.period_num,
        ex.start_minute != null ? minutesToClockTime(ex.start_minute) : '',
        ex.end_minute != null ? minutesToClockTime(ex.end_minute) : '',
        ex.start_minute ?? '',
        ex.end_minute ?? '',
        ex.units ?? 1,
        ex.subject_id,
        subjectNameById.get(ex.subject_id) ?? '',
        ex.status,
      ])
    );
  }

  lines.push('');
  appendManualAdjustmentsSection(
    lines,
    snapshot.manualAdjustments ?? [],
    snapshot.subjects
  );

  lines.push('');
  appendAttendanceLogSection(lines, snapshot.attendanceLog, subjectTypesById);

  return lines.join('\r\n');
}
