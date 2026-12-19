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
  periodTimings?: Array<{
    id: number;
    day_of_week: string | null;
    period_num: number;
    start_time: string;
    end_time: string;
    start_minute: number | null;
    end_minute: number | null;
  }>;
  subjectAliases?: Array<{
    id: number;
    alias_normalized: string;
    subject_id: number;
    created_at: string;
  }>;
  exceptions?: Array<{
    id: number;
    date: string;
    period_num: number;
    class_id?: string | null;
    subject_id: number;
    start_minute?: number | null;
    end_minute?: number | null;
    units?: number;
    status: 'absent' | 'cancelled';
  }>;
}): SQLiteDatabase {
  const semesterStart = overrides?.semesterStart ?? '2026-12-01';
  const subjects = overrides?.subjects ?? [
    { id: 1, name: 'DBMS Lab', type: 'lab', manual_held_offset: 0, manual_attended_offset: 0 },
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
      if (sql.includes('FROM PeriodTimings')) return overrides?.periodTimings ?? [];
      if (sql.includes('FROM SubjectAliases')) return overrides?.subjectAliases ?? [];
      if (sql.includes('FROM DailyExceptions')) return overrides?.exceptions ?? [];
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
    const res = await exportSingleSubjectCsv(db, 1);

    expect(res.filename).toMatch(/^the75-dbms-lab-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(res.uri).toBe(`/mock-documents/${res.filename}`);
    expect(res.shared).toBe(true);
    expect(mockFileWrite).toHaveBeenCalledTimes(1);
    const writtenCsv = mockFileWrite.mock.calls[0][0] as string;
    expect(writtenCsv).toContain('1,DBMS Lab,lab,1,1,0,100.00,0,0,1,1');
    expect(writtenCsv).toContain('1,DBMS Lab,lab,2026-12-12,Saturday,Manual,,,Added Held (Attended)');
    expect(writtenCsv).toContain('4,1,DBMS Lab,lab,2026-12-12,Saturday,Added Held (Attended),1,1,Saturday session');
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
    expect(entireCsv).toContain('## PERIOD TIMING TEMPLATES');
    expect(entireCsv).toContain('## SUBJECT ALIASES');
    expect(entireCsv).toContain('## DAILY EXCEPTION DETAILS');
    expect(entireCsv).toContain('4,1,DBMS Lab,lab,2026-12-12,Saturday,Added Held (Attended),1,1,Saturday session');
  });

  it('includes weekday period templates, subject aliases, and exception metadata in entire CSV export', async () => {
    const db = createMockDb({
      periodTimings: [
        {
          id: 9,
          day_of_week: 'Friday',
          period_num: 2,
          start_time: '14:00',
          end_time: '16:00',
          start_minute: 840,
          end_minute: 960,
        },
      ],
      subjectAliases: [
        {
          id: 11,
          alias_normalized: 'dbms practical',
          subject_id: 1,
          created_at: '2026-12-01T09:00:00.000Z',
        },
      ],
      exceptions: [
        {
          id: 15,
          date: '2026-12-11',
          period_num: 0,
          class_id: 'cls_dbms_fri',
          subject_id: 1,
          start_minute: 840,
          end_minute: 960,
          units: 2,
          status: 'absent',
        },
      ],
    });

    await exportEntireDataCsv(db);
    const csv = mockFileWrite.mock.calls[0][0] as string;
    expect(csv).toContain('9,Friday,2,14:00,16:00,840,960');
    expect(csv).toContain('11,dbms practical,1,DBMS Lab,lab,2026-12-01T09:00:00.000Z');
    expect(csv).toContain('15,cls_dbms_fri,2026-12-11,0,14:00,16:00,840,960,2,1,DBMS Lab,absent');
  });

  it('throws clear errors when database or subject is missing', async () => {
    const emptyDb = createMockDb({ semesterStart: '', subjects: [], manualAdjustments: [] });
    await expect(exportSubjectsSummaryCsv(emptyDb)).rejects.toThrow('No subjects found');
    await expect(exportEntireDataCsv(emptyDb)).rejects.toThrow('No attendance data found');
    await expect(exportSingleSubjectCsv(emptyDb, 999)).rejects.toThrow('Subject not found');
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
