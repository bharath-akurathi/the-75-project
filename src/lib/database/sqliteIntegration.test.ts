import type { SQLiteDatabase } from 'expo-sqlite';
import { migrateDatabase } from './migrations';
import {
  addExamPeriod,
  addManualAdjustment,
  addSlot,
  addSubject,
  bulkInsertPeriodTimings,
  deleteExamPeriod,
  deleteManualAdjustment,
  deleteSlot,
  deleteSlotProspective,
  deleteSlotWholeSemester,
  getAllSlots,
  getAllSubjects,
  getPreferences,
  getSlotsForDay,
  importTimetableData,
  resetAllData,
  resolveSlotConflict,
  setCalculationMode,
  setException,
  setOnboardingComplete,
  setSemesterEnd,
  setSemesterStart,
  SlotConflictError,
  updateSubjectOffsets,
} from './queries';
import {
  calculateAggregate,
  calculateClassesNeeded,
  calculatePerSubject,
  calculateSafeBunks,
  formatAttendanceCsvPercentage,
  formatAttendancePercentage,
  getHeatmapData,
  getSubjectAttendanceHistory,
  getTodayStats,
  isAttendanceEligible,
} from './calculations';
import { subscribeAppReset } from './resetSignal';
import { sanitizePayloadForSupabase } from './syncWorker';
import { validateTimetableJson } from '@/utils/jsonValidator';

type SqlStatementResult = { lastInsertRowid: number | bigint; changes: number | bigint };

interface NodeSqliteDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => {
    run: (...params: unknown[]) => SqlStatementResult;
    get: (...params: unknown[]) => unknown;
    all: (...params: unknown[]) => unknown[];
  };
  close: () => void;
}

function createInMemorySqliteDb(): SQLiteDatabase & { close: () => void } {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { DatabaseSync } = require('node:sqlite') as {
    DatabaseSync: new (path: string) => NodeSqliteDatabase;
  };
  const nativeDb = new DatabaseSync(':memory:');

  const bindArgs = (params: unknown[]): (string | number | bigint | Uint8Array | null)[] => {
    const flat =
      params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
    return flat.map((v) =>
      v === undefined ? null : (v as string | number | bigint | Uint8Array | null)
    );
  };

  const db = {
    execAsync: async (source: string): Promise<void> => {
      nativeDb.exec(source);
    },
    runAsync: async (source: string, ...params: unknown[]) => {
      const stmt = nativeDb.prepare(source);
      const res = stmt.run(...bindArgs(params));
      return {
        lastInsertRowId: Number(res.lastInsertRowid ?? 0),
        changes: Number(res.changes ?? 0),
      };
    },
    getFirstAsync: async <T>(source: string, ...params: unknown[]): Promise<T | null> => {
      const stmt = nativeDb.prepare(source);
      const row = stmt.get(...bindArgs(params)) as T | undefined;
      return row ?? null;
    },
    getAllAsync: async <T>(source: string, ...params: unknown[]): Promise<T[]> => {
      const stmt = nativeDb.prepare(source);
      return stmt.all(...bindArgs(params)) as T[];
    },
    withTransactionAsync: async (task: () => Promise<void>): Promise<void> => {
      nativeDb.exec('BEGIN IMMEDIATE;');
      try {
        await task();
        nativeDb.exec('COMMIT;');
      } catch (err) {
        try {
          nativeDb.exec('ROLLBACK;');
        } catch {
          // Ignore rollback failure
        }
        throw err;
      }
    },
    close: () => {
      nativeDb.close();
    },
  };

  return db as unknown as SQLiteDatabase & { close: () => void };
}

describe('V3 Unified Attendance, Sync & Regression Suite (real SQLite)', () => {
  const FROZEN_NOW = new Date(2026, 11, 16, 12, 0, 0); // Wed Dec 16 2026 12:00 local

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FROZEN_NOW);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  async function seedAlgorithmsWedP1(
    db: SQLiteDatabase,
    semesterStart = '2026-12-09',
    semesterEnd = '2026-12-16'
  ) {
    await migrateDatabase(db);
    await setCalculationMode(db, 'aggregate');
    await setSemesterStart(db, semesterStart);
    await setSemesterEnd(db, semesterEnd);
    const subjectId = await addSubject(db, 'Algorithms', 'theory');
    const slotId = await addSlot(db, 'Wednesday', 1, subjectId);
    return { subjectId, slotId };
  }

  it('A1: enforces min(today, semester_end), handles future starts, and preserves open-ended behavior', async () => {
    const db = createInMemorySqliteDb();
    try {
      const { subjectId } = await seedAlgorithmsWedP1(db, '2026-12-09', '2026-12-16');

      expect(await calculateAggregate(db)).toMatchObject({ totalAttended: 2, totalHeld: 2 });

      await setSemesterEnd(db, '2026-12-15');
      expect(await calculateAggregate(db)).toMatchObject({ totalAttended: 1, totalHeld: 1 });
      expect(await calculatePerSubject(db)).toEqual([
        expect.objectContaining({ subjectName: 'Algorithms', attended: 1, held: 1 }),
      ]);
      const dec15History = await getSubjectAttendanceHistory(db);
      expect(dec15History[subjectId].map((e) => e.date)).toEqual(['2026-12-09']);

      // Empty end keeps open-ended behavior through today (Dec 16 -> 2/2)
      await setSemesterEnd(db, '');
      expect(await calculateAggregate(db)).toMatchObject({ totalAttended: 2, totalHeld: 2 });

      // Future semester start -> 0/0 ('No classes held')
      await setSemesterStart(db, '2026-12-20');
      expect(await calculateAggregate(db)).toMatchObject({
        totalAttended: 0,
        totalHeld: 0,
        displayPercentage: 'No classes held',
        isEligible: false,
      });
    } finally {
      db.close();
    }
  });

  it('A2: multi-day retroactive exams exclude prior exceptions cleanly and restore them when removed', async () => {
    const db = createInMemorySqliteDb();
    try {
      const { subjectId } = await seedAlgorithmsWedP1(db, '2026-12-09', '2026-12-16');

      await setException(db, '2026-12-09', 1, subjectId, 'absent');
      expect(await calculateAggregate(db)).toMatchObject({ totalAttended: 1, totalHeld: 2 });

      const examId = await addExamPeriod(db, 'Midterms', '2026-12-08', '2026-12-10');
      expect(await calculateAggregate(db)).toMatchObject({ totalAttended: 1, totalHeld: 1 });
      expect(await calculatePerSubject(db)).toEqual([
        expect.objectContaining({ attended: 1, held: 1 }),
      ]);
      const historyDuringExam = await getSubjectAttendanceHistory(db);
      expect(historyDuringExam[subjectId].map((e) => e.date)).toEqual(['2026-12-16']);

      // Overlapping exam spanning full semester -> 0/0
      const fullSemExamId = await addExamPeriod(db, 'Finals', '2026-12-09', '2026-12-16');
      expect(await calculateAggregate(db)).toMatchObject({ totalAttended: 0, totalHeld: 0 });

      // Remove exams -> underlying Dec 9 absence restores 1/2
      await deleteExamPeriod(db, fullSemExamId);
      await deleteExamPeriod(db, examId);
      expect(await calculateAggregate(db)).toMatchObject({ totalAttended: 1, totalHeld: 2 });
    } finally {
      db.close();
    }
  });

  it('A3: prospective vs whole-semester schedule edits preserve history without negative counts', async () => {
    const db = createInMemorySqliteDb();
    try {
      const { subjectId, slotId } = await seedAlgorithmsWedP1(db, '2026-12-09', '2026-12-16');
      await setException(db, '2026-12-09', 1, subjectId, 'absent');

      await deleteSlotProspective(db, slotId, '2026-12-16');
      expect(await calculateAggregate(db)).toMatchObject({ totalAttended: 0, totalHeld: 1 });

      await deleteSlotWholeSemester(db, slotId);
      expect(await calculateAggregate(db)).toMatchObject({ totalAttended: 0, totalHeld: 0 });
      expect(await calculatePerSubject(db)).toEqual([
        expect.objectContaining({ attended: 0, held: 0 }),
      ]);
    } finally {
      db.close();
    }
  });

  it('A4: repeated imports are idempotent, detect conflicts, and roll back atomically on error', async () => {
    const db = createInMemorySqliteDb();
    try {
      const { subjectId } = await seedAlgorithmsWedP1(db, '2026-12-09', '2026-12-16');
      await setException(db, '2026-12-09', 1, subjectId, 'absent');

      const payload = validateTimetableJson(
        JSON.stringify({
          slots: [{ day: 'Wednesday', period_number: 1, subject_raw: 'Algorithms', is_lab: false }],
        })
      ).data!;

      const secondImport = await importTimetableData(db, payload);
      expect(secondImport).toMatchObject({ importedSubjects: 0, addedSlots: 0, skippedDuplicates: 1 });
      expect(await getAllSlots(db)).toHaveLength(1);
      expect(await calculateAggregate(db)).toMatchObject({ totalAttended: 1, totalHeld: 2 });

      const dbmsId = await addSubject(db, 'DBMS', 'theory');
      await expect(addSlot(db, 'Wednesday', 1, dbmsId)).rejects.toThrow(SlotConflictError);

      // Failed DB write mid-transaction rolls back both subjects and slots
      const origRunAsync = db.runAsync.bind(db);
      let failNext = true;
      jest.spyOn(db, 'runAsync').mockImplementation(async (sql, ...params) => {
        if (failNext && typeof sql === 'string' && sql.includes('INSERT INTO timetable_slots')) {
          failNext = false;
          throw new Error('Injected SQLite error');
        }
        return origRunAsync(sql, ...params);
      });

      const newPayload = validateTimetableJson(
        JSON.stringify({
          slots: [{ day: 'Monday', period_number: 1, subject_raw: 'Graphics', is_lab: false }],
        })
      ).data!;

      await expect(importTimetableData(db, newPayload)).rejects.toThrow('Injected SQLite error');
      expect((await getAllSubjects(db)).some((s) => s.name === 'Graphics')).toBe(false);

      jest.restoreAllMocks();
      const retryRes = await importTimetableData(db, newPayload);
      expect(retryRes).toMatchObject({ importedSubjects: 1, addedSlots: 1 });
    } finally {
      db.close();
    }
  });

  it('A5: exact integer eligibility 4*attended >= 3*held and 2-decimal precision', () => {
    expect(isAttendanceEligible(38, 51)).toBe(false);
    expect(formatAttendancePercentage(38, 51)).toBe('74.51%');
    expect(formatAttendanceCsvPercentage(38, 51)).toBe('74.51');
    expect(calculateClassesNeeded(38, 51)).toBe(1);
    expect(calculateSafeBunks(38, 51)).toBe(-1);

    expect(isAttendanceEligible(39, 52)).toBe(true);
    expect(formatAttendancePercentage(39, 52)).toBe('75.00%');
    expect(formatAttendancePercentage(0, 0)).toBe('No classes held');
  });

  it('B2: dated manual adjustments remain separated from legacy offsets and follow semester window', async () => {
    const db = createInMemorySqliteDb();
    try {
      const { subjectId } = await seedAlgorithmsWedP1(db, '2026-12-09', '2026-12-16');
      await updateSubjectOffsets(db, subjectId, 1, 1);

      const adjId = await addManualAdjustment(db, {
        subjectId,
        date: '2026-12-10',
        heldDelta: 1,
        attendedDelta: 1,
        actionType: 'add_held_attended',
        note: 'Extra session',
      });

      expect((await getAllSubjects(db))[0]).toMatchObject({
        manual_held_offset: 1,
        manual_attended_offset: 1,
      });
      expect(await calculatePerSubject(db)).toEqual([
        expect.objectContaining({ held: 4, attended: 4 }),
      ]);

      await setSemesterStart(db, '2026-12-12');
      expect(await calculatePerSubject(db)).toEqual([
        expect.objectContaining({ held: 2, attended: 2 }),
      ]);

      await setSemesterStart(db, '2026-12-09');
      expect(await calculatePerSubject(db)).toEqual([
        expect.objectContaining({ held: 4, attended: 4 }),
      ]);

      await deleteManualAdjustment(db, adjId);
      expect(await calculatePerSubject(db)).toEqual([
        expect.objectContaining({ held: 3, attended: 3 }),
      ]);
    } finally {
      db.close();
    }
  });

  it('B3: multi-period labs via end_period_number or period_span count per session with combined timings', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      await setCalculationMode(db, 'aggregate');
      await setSemesterStart(db, '2026-12-09');
      await setSemesterEnd(db, '2026-12-16');
      await bulkInsertPeriodTimings(db, [
        { period_num: 2, start_time: '11:30', end_time: '13:00' },
        { period_num: 3, start_time: '14:00', end_time: '15:30' },
      ]);

      const parsed = validateTimetableJson(
        JSON.stringify({
          slots: [
            { day: 'Wednesday', period_number: 2, period_span: 2, subject_raw: 'DBMS Lab', is_lab: true },
          ],
        })
      );
      expect(parsed.valid).toBe(true);
      await importTimetableData(db, parsed.data!);

      const wedSlots = await getSlotsForDay(db, 'Wednesday', '2026-12-16');
      expect(wedSlots).toHaveLength(1);
      expect(wedSlots[0]).toMatchObject({
        period_num: 2,
        end_period_num: 3,
        start_time: '11:30',
        end_time: '15:30',
        subject_type: 'lab',
      });
      expect(await calculatePerSubject(db)).toEqual([
        expect.objectContaining({ subjectName: 'DBMS Lab', held: 2, attended: 2 }),
      ]);
    } finally {
      db.close();
    }
  });

  it('B5: resetAllData clears all V3 tables atomically, rolls back on failure, and emits reset signal', async () => {
    const db = createInMemorySqliteDb();
    try {
      const { subjectId } = await seedAlgorithmsWedP1(db);
      await setOnboardingComplete(db);
      await setException(db, '2026-12-09', 1, subjectId, 'absent');

      const listener = jest.fn();
      const unsub = subscribeAppReset(listener);

      jest.spyOn(db, 'execAsync').mockRejectedValueOnce(new Error('Disk error'));
      await expect(resetAllData(db)).rejects.toThrow('Disk error');
      expect(listener).not.toHaveBeenCalled();
      expect((await getPreferences(db)).onboarding_complete).toBe(1);

      jest.restoreAllMocks();
      await resetAllData(db);
      unsub();

      expect(listener).toHaveBeenCalledTimes(1);
      expect((await getPreferences(db)).onboarding_complete).toBe(0);
      expect(await getAllSubjects(db)).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it('B8 + Legacy V2->V3 upgrade: migrates PascalCase V2 SQLite history cleanly into V3 UUID schema without losing data', async () => {
    const db = createInMemorySqliteDb();
    try {
      // Seed real V2 PascalCase SQLite database
      await db.execAsync(`
        CREATE TABLE UserPreferences (
          id INTEGER PRIMARY KEY NOT NULL DEFAULT 1,
          calculation_mode TEXT NOT NULL DEFAULT 'per_subject',
          semester_start TEXT NOT NULL DEFAULT '2026-12-09',
          semester_end TEXT NOT NULL DEFAULT '2026-12-16',
          exam_start TEXT,
          exam_end TEXT,
          onboarding_complete INTEGER NOT NULL DEFAULT 1
        );
        INSERT INTO UserPreferences (id, calculation_mode) VALUES (1, 'per_subject');
        CREATE TABLE Subjects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'theory',
          manual_held_offset INTEGER NOT NULL DEFAULT 0,
          manual_attended_offset INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO Subjects (id, name, type) VALUES (1, 'Subject A', 'theory');
        INSERT INTO Subjects (id, name, type) VALUES (2, 'Subject B', 'theory');
        CREATE TABLE TimetableSlots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          day_of_week TEXT NOT NULL,
          period_num INTEGER NOT NULL,
          end_period_num INTEGER,
          subject_id INTEGER NOT NULL,
          effective_from TEXT,
          effective_to TEXT,
          needs_resolution INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO TimetableSlots (day_of_week, period_num, subject_id) VALUES ('Wednesday', 1, 1);
        INSERT INTO TimetableSlots (day_of_week, period_num, subject_id) VALUES ('Wednesday', 1, 2);
        INSERT INTO TimetableSlots (day_of_week, period_num, subject_id) VALUES ('Monday', 2, 1);
        INSERT INTO TimetableSlots (day_of_week, period_num, subject_id) VALUES ('Monday', 2, 1);
        CREATE TABLE DailyExceptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          date TEXT NOT NULL,
          period_num INTEGER NOT NULL,
          subject_id INTEGER NOT NULL,
          status TEXT NOT NULL
        );
        INSERT INTO DailyExceptions (date, period_num, subject_id, status) VALUES ('2026-12-09', 1, 2, 'absent');
        CREATE TABLE ExamPeriods (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          start_date TEXT NOT NULL,
          end_date TEXT NOT NULL
        );
        INSERT INTO ExamPeriods (name, start_date, end_date) VALUES ('Quiz', '2026-12-11', '2026-12-11');
        PRAGMA user_version = 5;
      `);

      await migrateDatabase(db);
      expect(
        (await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;'))?.user_version
      ).toBe(6);

      const prefs = await getPreferences(db);
      expect(prefs).toMatchObject({
        calculation_mode: 'per_subject',
        semester_start: '2026-12-09',
        semester_end: '2026-12-16',
        onboarding_complete: 1,
      });

      const slots = await getAllSlots(db);
      // Duplicate Subject A Mon P2 deduplicated to 1; conflicting Wed P1 Subject A & Subject B both preserved!
      expect(slots).toHaveLength(3);
      const wedSlotA = slots.find((s) => s.day_of_week === 'Wednesday' && s.subject_name === 'Subject A')!;
      const wedSlotB = slots.find((s) => s.day_of_week === 'Wednesday' && s.subject_name === 'Subject B')!;
      expect(wedSlotA.needs_resolution).toBe(1);
      expect(wedSlotB.needs_resolution).toBe(1);

      // Historical Bug 1 regression: Resolve Keep B -> From Today Onward preserves Dec 9 absence!
      await resolveSlotConflict(db, wedSlotB.id, 'prospective', '2026-12-16');

      expect((await getSlotsForDay(db, 'Wednesday', '2026-12-16')).map((s) => s.subject_name)).toEqual([
        'Subject B',
      ]);
      expect((await getSlotsForDay(db, 'Wednesday', '2026-12-09')).map((s) => s.subject_name)).toEqual([
        'Subject A',
        'Subject B',
      ]);
      expect(await getTodayStats(db, 'Wednesday', '2026-12-09')).toEqual({
        totalClasses: 2,
        attended: 1,
        absent: 1,
        cancelled: 0,
      });

      const statsAfter = await calculatePerSubject(db);
      expect(statsAfter.find((s) => s.subjectName === 'Subject B')).toMatchObject({
        attended: 1,
        held: 2,
      });
    } finally {
      db.close();
    }
  });

  it('Historical Bug 2 + Bug 2 & Bug 3 regressions: whole-semester promotion on same subject and range overlap checks', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      await setSemesterStart(db, '2026-12-09');
      await setSemesterEnd(db, '2026-12-16');

      const idA = await addSubject(db, 'Subject A', 'theory');
      const idB = await addSubject(db, 'Subject B', 'theory');

      await addSlot(db, 'Wednesday', 1, idA);
      await addSlot(db, 'Wednesday', 1, idB, {
        effectiveFrom: '2026-12-16',
        onConflict: 'replace_prospective',
      });

      // Applying same subject B for Whole Semester surfaces conflict under fail, replaces cleanly under replace_retrospective
      await expect(
        addSlot(db, 'Wednesday', 1, idB, { effectiveFrom: null, onConflict: 'fail' })
      ).rejects.toThrow(SlotConflictError);
      await addSlot(db, 'Wednesday', 1, idB, {
        effectiveFrom: null,
        onConflict: 'replace_retrospective',
      });

      const stats = await calculatePerSubject(db);
      expect(stats.find((s) => s.subjectId === idA)).toMatchObject({ attended: 0, held: 0 });
      expect(stats.find((s) => s.subjectId === idB)).toMatchObject({ attended: 2, held: 2 });

      // Multi-period lab P1-P2 rejects overlapping P2 in manual add and JSON import
      const labPayload = validateTimetableJson(
        JSON.stringify({
          slots: [
            { day: 'Thursday', period_number: 1, end_period_number: 2, subject_raw: 'Lab', is_lab: true },
          ],
        })
      ).data!;
      await importTimetableData(db, labPayload);
      await expect(addSlot(db, 'Thursday', 2, idA)).rejects.toThrow(SlotConflictError);

      // Heatmap uses unified calculation report without negative or out-of-window counts
      const heatmap = await getHeatmapData(db, '2026-12-09', 10);
      expect(heatmap.find((h) => h.date === '2026-12-16')?.intensity).toBe(4);
      expect(heatmap.find((h) => h.date === '2026-12-08')?.intensity).toBe(0);
    } finally {
      db.close();
    }
  });

  it('Sync outbox sanitization converts local V3 columns cleanly for Supabase', () => {
    const sanitizedSubj = sanitizePayloadForSupabase('subjects', {
      id: 'sub-1',
      type: 'lab',
      manual_held_offset: 2,
      manual_attended_offset: 1,
    });
    expect(sanitizedSubj).toEqual({ id: 'sub-1', type: 'ug' });

    const sanitizedSlot = sanitizePayloadForSupabase('timetable_slots', {
      id: 'slot-1',
      period: 2,
      end_period_num: 3,
      effective_from: '2026-12-09',
      effective_to: null,
      needs_resolution: 1,
    });
    expect(sanitizedSlot).toEqual({ id: 'slot-1', period: 2, period_span: 2 });
  });
});
