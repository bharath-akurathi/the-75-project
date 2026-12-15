import { Alert } from 'react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import * as Haptics from 'expo-haptics';
import * as Sharing from 'expo-sharing';

const mockFileCreate = jest.fn();
const mockFileWrite = jest.fn();

jest.mock('expo-file-system', () => ({
  Paths: { cache: '/mock-cache' },
  File: jest.fn().mockImplementation((_dir: string, filename: string) => ({
    uri: `/mock-cache/${filename}`,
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
  subjects?: Array<{ id: number; name: string; type: 'theory' | 'lab'; manual_held_offset: number; manual_attended_offset: number }>;
  manualAdjustments?: Array<{
    id: number;
    subject_id: number;
    date: string;
    held_delta: number;
    attended_delta: number;
    action_type: string;
    note: string | null;
  }>;
}): SQLiteDatabase {
  const semesterStart = overrides?.semesterStart ?? '';
  const subjects = overrides?.subjects ?? [
    { id: 1, name: 'DBMS Lab', type: 'lab', manual_held_offset: 1, manual_attended_offset: 1 },
  ];
  const manualAdjustments = overrides?.manualAdjustments ?? [
    {
      id: 4,
      subject_id: 1,
      date: '2026-12-12',
      held_delta: 1,
      attended_delta: 1,
      action_type: 'add_held_attended',
      note: 'Saturday session',
    },
  ];

  return {
    getFirstAsync: jest.fn().mockResolvedValue({
      id: 1,
      calculation_mode: 'per_subject',
      semester_start: semesterStart,
      semester_end: '',
      exam_start: null,
      exam_end: null,
      onboarding_complete: 1,
    }),
    getAllAsync: jest.fn(async (sql: string) => {
      if (sql.includes('FROM Subjects')) return subjects;
      if (sql.includes('FROM ManualAdjustments')) return manualAdjustments;
      return [];
    }),
  } as unknown as SQLiteDatabase;
}

describe('exportService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (Sharing.isAvailableAsync as jest.Mock).mockResolvedValue(true);
  });

  it('exports single subject CSV with dated manual adjustments even without semester_start', async () => {
    const db = createMockDb();
    const res = await exportSingleSubjectCsv(db, 1);

    expect(res.filename).toMatch(/^the75-dbms-lab-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(res.shared).toBe(true);
    expect(mockFileWrite).toHaveBeenCalledTimes(1);
    const writtenCsv = mockFileWrite.mock.calls[0][0] as string;
    expect(writtenCsv).toContain('1,DBMS Lab,lab,1,1,0,100.00,0,0,1,1');
    expect(writtenCsv).toContain('1,DBMS Lab,lab,2026-12-12,Saturday,Manual,,,Added Held (Attended)');
    expect(writtenCsv).toContain('4,1,DBMS Lab,lab,2026-12-12,Saturday,Added Held (Attended),1,1,Saturday session');
    expect(Sharing.shareAsync).toHaveBeenCalledTimes(1);
  });

  it('exports all subjects summary CSV and entire data CSV with manual adjustments', async () => {
    const db = createMockDb();
    const subjectsRes = await exportSubjectsSummaryCsv(db);
    expect(subjectsRes.filename).toMatch(/^the75-subjects-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(mockFileWrite.mock.calls[0][0]).toContain('## MANUAL ADJUSTMENTS');

    const entireRes = await exportEntireDataCsv(db);
    expect(entireRes.filename).toMatch(/^the75-entire-data-\d{4}-\d{2}-\d{2}\.csv$/);
    const entireCsv = mockFileWrite.mock.calls[1][0] as string;
    expect(entireCsv).toContain('## PREFERENCES');
    expect(entireCsv).toContain('## MANUAL ADJUSTMENTS');
    expect(entireCsv).toContain('4,1,DBMS Lab,lab,2026-12-12,Saturday,Added Held (Attended),1,1,Saturday session');
  });

  it('throws clear errors when database or subject is missing', async () => {
    const emptyDb = createMockDb({ subjects: [], manualAdjustments: [] });
    await expect(exportSubjectsSummaryCsv(emptyDb)).rejects.toThrow('No subjects found');
    await expect(exportEntireDataCsv(emptyDb)).rejects.toThrow('No attendance data found');
    await expect(exportSingleSubjectCsv(emptyDb, 999)).rejects.toThrow('Subject not found');
  });

  it('shows local-save alert when sharing is unavailable and error alert on failure', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const db = createMockDb();

    (Sharing.isAvailableAsync as jest.Mock).mockResolvedValueOnce(false);
    await runCsvExportWithFeedback(db, 'subjects');
    expect(Haptics.notificationAsync).toHaveBeenCalledTimes(1);
    expect(alertSpy).toHaveBeenCalledWith(
      'Export Saved',
      expect.stringContaining('sharing is unavailable')
    );

    await runCsvExportWithFeedback(db, 'subject');
    expect(alertSpy).toHaveBeenCalledWith('Export Failed', 'Missing subject ID for export.');

    alertSpy.mockRestore();
  });
});
