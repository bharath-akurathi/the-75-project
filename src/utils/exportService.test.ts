import { Alert } from 'react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import * as Haptics from 'expo-haptics';
import * as Sharing from 'expo-sharing';

const mockFileCreate = jest.fn();
const mockFileWrite = jest.fn();

jest.mock('expo-file-system', () => ({
  Paths: { document: '/mock-documents', cache: '/mock-cache' },
  File: jest.fn().mockImplementation((_dir: string, filename: string) => ({
    uri: `/mock-documents/${filename}`,
    exists: true,
    create: mockFileCreate,
    write: mockFileWrite,
  })),
}));

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn().mockResolvedValue(true),
  shareAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('expo-haptics', () => ({
  notificationAsync: jest.fn().mockResolvedValue(undefined),
  NotificationFeedbackType: { Success: 'success' },
}));

import {
  exportEntireDataCsv,
  exportSingleSubjectCsv,
  exportSubjectsSummaryCsv,
  runCsvExportWithFeedback,
} from './exportService';

function createMockDb(overrides?: {
  semesterStart?: string;
  subjects?: Array<{
    id: string;
    name: string;
    type: string;
    is_lab: number;
    is_optional: number;
    min_attendance_override: null;
    manual_held_offset: number;
    manual_attended_offset: number;
  }>;
  manualAdjustments?: Array<{
    id: string;
    subject_id: string;
    date: string;
    held_delta: number;
    attended_delta: number;
    action_type: string;
    note: string | null;
  }>;
}): SQLiteDatabase {
  const semesterStart = overrides?.semesterStart ?? '2026-12-01';
  const subjects = overrides?.subjects ?? [
    {
      id: 'sub-1',
      name: 'DBMS Lab',
      type: 'lab',
      is_lab: 1,
      is_optional: 0,
      min_attendance_override: null,
      manual_held_offset: 0,
      manual_attended_offset: 0,
    },
  ];
  const manualAdjustments = overrides?.manualAdjustments ?? [
    {
      id: 'adj-4',
      subject_id: 'sub-1',
      date: '2026-12-12',
      held_delta: 1,
      attended_delta: 1,
      action_type: 'add_held_attended',
      note: 'Saturday session',
    },
  ];

  return {
    getFirstAsync: jest.fn(async (sql: string) => {
      if (sql.includes('FROM students WHERE id =')) {
        return { id: 'stu-1', current_semester_id: 'sem-1', mode: 'per_subject' };
      }
      if (sql.includes('FROM students')) return { id: 'stu-1' };
      if (sql.includes('FROM semesters') && sql.includes('start_date')) {
        return { start_date: semesterStart, end_date: '', exam_start_date: null, exam_end_date: null };
      }
      if (sql.includes('FROM semesters')) return { id: 'sem-1' };
      return null;
    }),
    getAllAsync: jest.fn(async (sql: string) => {
      if (sql.includes('FROM subjects')) return subjects;
      if (sql.includes('FROM manual_adjustments')) return manualAdjustments;
      return [];
    }),
  } as unknown as SQLiteDatabase;
}

describe('exportService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (Sharing.isAvailableAsync as jest.Mock).mockResolvedValue(true);
  });

  it('exports single subject CSV to durable document storage with dated manual adjustments', async () => {
    const db = createMockDb({ semesterStart: '2026-12-01' });
    const res = await exportSingleSubjectCsv(db, 'sub-1');

    expect(res.filename).toMatch(/^the75-dbms-lab-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(res.uri).toBe(`/mock-documents/${res.filename}`);
    expect(res.shared).toBe(true);
    expect(mockFileWrite).toHaveBeenCalledTimes(1);
    const writtenCsv = mockFileWrite.mock.calls[0][0] as string;
    expect(writtenCsv).toContain('sub-1,DBMS Lab,lab,1,1,0,100.00,0,0,1,1');
    expect(writtenCsv).toContain(
      'sub-1,DBMS Lab,lab,2026-12-12,Saturday,Added Held (Attended),,,attended,manual_edit,Saturday session'
    );
    expect(writtenCsv).toContain(
      'adj-4,sub-1,DBMS Lab,lab,2026-12-12,Saturday,Added Held (Attended),1,1,Saturday session'
    );
    expect(Sharing.shareAsync).toHaveBeenCalledTimes(1);
  });

  it('exports all subjects summary CSV and entire data CSV with manual adjustments', async () => {
    const db = createMockDb({ semesterStart: '2026-12-01' });
    const subjectsRes = await exportSubjectsSummaryCsv(db);
    expect(subjectsRes.filename).toMatch(/^the75-subjects-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(mockFileWrite.mock.calls[0][0]).toContain('## MANUAL ADJUSTMENTS');

    const entireRes = await exportEntireDataCsv(db);
    expect(entireRes.filename).toMatch(/^the75-entire-data-\d{4}-\d{2}-\d{2}\.csv$/);
    const entireCsv = mockFileWrite.mock.calls[1][0] as string;
    expect(entireCsv).toContain('## PREFERENCES');
    expect(entireCsv).toContain('## MANUAL ADJUSTMENTS');
    expect(entireCsv).toContain(
      'adj-4,sub-1,DBMS Lab,lab,2026-12-12,Saturday,Added Held (Attended),1,1,Saturday session'
    );
  });

  it('throws clear errors when database or subject is missing', async () => {
    const emptyDb = createMockDb({ semesterStart: '', subjects: [], manualAdjustments: [] });
    await expect(exportSubjectsSummaryCsv(emptyDb)).rejects.toThrow('No subjects found');
    await expect(exportEntireDataCsv(emptyDb)).rejects.toThrow('No attendance data found');
    await expect(exportSingleSubjectCsv(emptyDb, 'missing-id')).rejects.toThrow('Subject not found');
  });

  it('saves to durable app documents when sharing is unavailable and alerts on share failure', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const db = createMockDb();

    (Sharing.isAvailableAsync as jest.Mock).mockResolvedValueOnce(false);
    await runCsvExportWithFeedback(db, 'subjects');
    expect(Haptics.notificationAsync).toHaveBeenCalledTimes(1);
    expect(alertSpy).toHaveBeenCalledWith(
      'Saved to App Documents',
      expect.stringContaining('/mock-documents/')
    );

    (Sharing.shareAsync as jest.Mock).mockRejectedValueOnce(new Error('No share targets'));
    await runCsvExportWithFeedback(db, 'subjects');
    expect(alertSpy).toHaveBeenCalledWith(
      'Export Failed',
      expect.stringContaining('sharing failed: No share targets')
    );

    await runCsvExportWithFeedback(db, 'subject');
    expect(alertSpy).toHaveBeenCalledWith('Export Failed', 'Missing subject ID for export.');

    alertSpy.mockRestore();
  });
});
