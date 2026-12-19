/**
 * The 75 Project — CSV Export Service
 * Queries SQLite state, generates CSV output, and writes/shares the .csv file across platforms.
 */

import { Alert, Platform } from 'react-native';
import { File, Paths } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import * as Sharing from 'expo-sharing';
import type { SQLiteDatabase } from 'expo-sqlite';
import {
  loadAttendanceReport,
  type SubjectClassEntry,
} from '@/database/calculations';
import {
  getAllPeriodTimingTemplates,
  getAllPeriodTimings,
  getAllSlots,
  getAllSubjects,
  getExamPeriods,
  getExceptionsBetween,
  getManualAdjustments,
  getPreferences,
  getSubjectAliases,
  type Subject,
} from '@/database/queries';
import { formatDate } from '@/utils/dateHelpers';
import {
  buildEntireDataCsv,
  buildSingleSubjectCsv,
  buildSubjectsSummaryCsv,
  type AttendanceLogCsvRow,
  type FullAppDataSnapshot,
} from '@/utils/csvExport';

export interface CsvExportResult {
  filename: string;
  uri?: string;
  shared: boolean;
}

export type CsvExportKind = 'subjects' | 'entire' | 'subject';

function flattenAttendanceLog(
  subjects: Subject[],
  historyBySubject: Record<number, SubjectClassEntry[]>
): AttendanceLogCsvRow[] {
  const subjectById = new Map(subjects.map((s) => [s.id, s]));
  const rows: AttendanceLogCsvRow[] = [];

  for (const [subjectIdStr, entries] of Object.entries(historyBySubject)) {
    const subjectId = Number(subjectIdStr);
    const subject = subjectById.get(subjectId);
    const subjectName = subject?.name ?? `Subject ${subjectId}`;
    const subjectType = subject?.type;
    for (const entry of entries) {
      rows.push({
        ...entry,
        subjectId,
        subjectName,
        subjectType,
      });
    }
  }

  // Group by subject name alphabetically, then newest date first, then period ascending
  rows.sort((a, b) => {
    const nameCmp = a.subjectName.localeCompare(b.subjectName);
    if (nameCmp !== 0) return nameCmp;
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return a.periodNum - b.periodNum;
  });

  return rows;
}

/**
 * Loads all database records and computed subject stats/history into a single export snapshot.
 */
export async function loadFullAppDataSnapshot(
  db: SQLiteDatabase
): Promise<FullAppDataSnapshot> {
  const today = formatDate(new Date());
  const [
    preferences,
    subjects,
    periodTimings,
    periodTimingTemplates,
    subjectAliases,
    slots,
    examPeriods,
    exceptions,
    manualAdjustments,
    report,
  ] = await Promise.all([
    getPreferences(db),
    getAllSubjects(db),
    getAllPeriodTimings(db),
    getAllPeriodTimingTemplates(db),
    getSubjectAliases(db),
    getAllSlots(db),
    getExamPeriods(db),
    getExceptionsBetween(db, '0000-01-01', '9999-12-31'),
    getManualAdjustments(db),
    loadAttendanceReport(db),
  ]);

  const attendanceLog = flattenAttendanceLog(subjects, report.historyBySubject);

  return {
    exportedAt: today,
    preferences,
    subjects,
    subjectStats: report.subjectResults,
    periodTimings,
    periodTimingTemplates,
    subjectAliases,
    slots,
    examPeriods,
    exceptions,
    manualAdjustments,
    attendanceLog,
  };
}

async function saveAndShareCsv(
  filename: string,
  csvContent: string,
  dialogTitle: string
): Promise<CsvExportResult> {
  if (Platform.OS === 'web' && typeof document !== 'undefined') {
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
    return { filename, uri: undefined, shared: true };
  }

  const file = new File(Paths.document, filename);
  file.create({ intermediates: true, overwrite: true });
  file.write(csvContent, { encoding: 'utf8' });

  if (!file.exists) {
    throw new Error(`Could not verify saved export file ${filename}.`);
  }

  const canShare = await Sharing.isAvailableAsync();
  if (!canShare) {
    return { filename, uri: file.uri, shared: false };
  }

  try {
    await Sharing.shareAsync(file.uri, {
      mimeType: 'text/csv',
      dialogTitle,
      UTI: 'public.comma-separated-values-text',
    });
  } catch (shareErr) {
    const detail = shareErr instanceof Error ? shareErr.message : 'Unable to open system share sheet.';
    throw new Error(`Saved ${filename} to app documents (${file.uri}), but sharing failed: ${detail}`);
  }

  return { filename, uri: file.uri, shared: true };
}

/**
 * Exports current attendance stats and complete class logs for all subjects as a CSV file.
 */
export async function exportSubjectsSummaryCsv(
  db: SQLiteDatabase
): Promise<CsvExportResult> {
  const today = formatDate(new Date());
  const [subjects, report, allManualAdjustments] = await Promise.all([
    getAllSubjects(db),
    loadAttendanceReport(db),
    getManualAdjustments(db),
  ]);

  if (subjects.length === 0) {
    throw new Error('No subjects found to export.');
  }

  const eligibleAdjustments = report.windowValid
    ? allManualAdjustments.filter(
        (a) => a.date >= report.effectiveStart && a.date <= report.effectiveEnd
      )
    : [];
  const attendanceLog = flattenAttendanceLog(subjects, report.historyBySubject);
  const csv = buildSubjectsSummaryCsv(
    subjects,
    report.subjectResults,
    attendanceLog,
    eligibleAdjustments
  );
  return saveAndShareCsv(
    `the75-subjects-${today}.csv`,
    csv,
    'Export All Subjects & Class History CSV'
  );
}

/**
 * Exports a single subject's summary metrics and complete class attendance log as a CSV file.
 */
export async function exportSingleSubjectCsv(
  db: SQLiteDatabase,
  subjectId: number
): Promise<CsvExportResult> {
  const today = formatDate(new Date());
  const [subjects, report, allSubjectAdjustments] = await Promise.all([
    getAllSubjects(db),
    loadAttendanceReport(db),
    getManualAdjustments(db, subjectId),
  ]);

  const subject = subjects.find((s) => s.id === subjectId);
  if (!subject) {
    throw new Error('Subject not found.');
  }

  const stat = report.subjectResults.find((s) => s.subjectId === subjectId);
  const entries = report.historyBySubject[subjectId] ?? [];
  const eligibleAdjustments = report.windowValid
    ? allSubjectAdjustments.filter(
        (a) => a.date >= report.effectiveStart && a.date <= report.effectiveEnd
      )
    : [];
  const safeSlug = subject.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || `subject-${subjectId}`;

  const csv = buildSingleSubjectCsv(subject, stat, entries, eligibleAdjustments);
  return saveAndShareCsv(
    `the75-${safeSlug}-${today}.csv`,
    csv,
    `Export ${subject.name} History CSV`
  );
}

/**
 * Exports the entire database state and class history as a structured CSV file and opens the share sheet.
 */
export async function exportEntireDataCsv(
  db: SQLiteDatabase
): Promise<CsvExportResult> {
  const snapshot = await loadFullAppDataSnapshot(db);
  const hasAnyData =
    snapshot.subjects.length > 0 ||
    snapshot.slots.length > 0 ||
    snapshot.periodTimings.length > 0 ||
    snapshot.examPeriods.length > 0 ||
    snapshot.exceptions.length > 0 ||
    (snapshot.manualAdjustments?.length ?? 0) > 0 ||
    Boolean(snapshot.preferences.semester_start);

  if (!hasAnyData) {
    throw new Error('No attendance data found to export.');
  }

  const csv = buildEntireDataCsv(snapshot);
  return saveAndShareCsv(
    `the75-entire-data-${snapshot.exportedAt}.csv`,
    csv,
    'Export Entire Attendance Data CSV'
  );
}

/**
 * Runs the requested CSV export with haptics and user-facing alerts if sharing is unavailable or empty.
 */
export async function runCsvExportWithFeedback(
  db: SQLiteDatabase,
  kind: CsvExportKind,
  subjectId?: number
): Promise<void> {
  try {
    let result: CsvExportResult;
    if (kind === 'subject') {
      if (subjectId == null) throw new Error('Missing subject ID for export.');
      result = await exportSingleSubjectCsv(db, subjectId);
    } else if (kind === 'subjects') {
      result = await exportSubjectsSummaryCsv(db);
    } else {
      result = await exportEntireDataCsv(db);
    }

    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    if (!result.shared) {
      Alert.alert(
        'Saved to App Documents',
        `System file sharing is unavailable on this device. ${result.filename} was saved in app storage (${result.uri ?? result.filename}).`
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to export CSV data.';
    Alert.alert('Export Failed', message);
  }
}
