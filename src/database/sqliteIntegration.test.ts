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
  getSubjectAttendanceHistory,
  getTodayStats,
  isAttendanceEligible,
} from './calculations';
import { validateTimetableJson } from '@/utils/jsonValidator';

type SqlParams = unknown[] | Record<string, unknown>;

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

/**
 * In-memory SQLiteDatabase adapter powered by Node's built-in node:sqlite engine
 * for real SQL, foreign-key, constraint, and migration integration tests.
 */
function createInMemorySqliteDb(): SQLiteDatabase & { close: () => void } {
  // Loaded via require so Jest module transforms don't reject node: prefix statically
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (path: string) => NodeSqliteDatabase };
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
          // Ignore rollback failure if already rolled back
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

describe('A1-A5 Attendance Regression Suite (real SQLite)', () => {
  const FROZEN_NOW = new Date(2026, 11, 16, 12, 0, 0); // Wed Dec 16 2026 12:00 local

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(FROZEN_NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function seedAlgorithmsWedP1(db: SQLiteDatabase, start = '2026-12-09', end = '2026-12-16') {
    await migrateDatabase(db);
    await setSemesterStart(db, start);
    await setSemesterEnd(db, end);
    const subjectId = await addSubject(db, 'Algorithms', 'theory');
    const slotId = await addSlot(db, 'Wednesday', 1, subjectId);
    return { subjectId, slotId };
  }

  it('A1: honors semester_end strictly when earlier than today across totals and history', async () => {
    const db = createInMemorySqliteDb();
    try {
      const { subjectId } = await seedAlgorithmsWedP1(db, '2026-12-09', '2026-12-15');

      const agg = await calculateAggregate(db, '2026-12-09');
      const perSub = await calculatePerSubject(db, '2026-12-09');
      const history = await getSubjectAttendanceHistory(db, '2026-12-09');

      expect(agg).toMatchObject({ totalAttended: 1, totalHeld: 1 });
      expect(perSub[0]).toMatchObject({ subjectId, attended: 1, held: 1 });
      expect(history[subjectId].map((e) => e.date)).toEqual(['2026-12-09']);

      // Setting end to exact today includes both Wednesdays
      await setSemesterEnd(db, '2026-12-16');
      expect(await calculateAggregate(db, '2026-12-09')).toMatchObject({ totalAttended: 2, totalHeld: 2 });

      // Empty end preserves open-ended behavior up to today
      await setSemesterEnd(db, '');
      expect(await calculateAggregate(db, '2026-12-09')).toMatchObject({ totalAttended: 2, totalHeld: 2 });

      // Future semester start yields 0/0
      await setSemesterStart(db, '2026-12-20');
      expect(await calculateAggregate(db, '2026-12-20')).toMatchObject({ totalAttended: 0, totalHeld: 0 });
      expect(await calculatePerSubject(db, '2026-12-20')).toEqual([
        expect.objectContaining({ subjectId, attended: 0, held: 0 }),
      ]);
    } finally {
      db.close();
    }
  });

  it('A2: retroactive exam ignores exceptions on exam day and preserves them if exam is removed', async () => {
    const db = createInMemorySqliteDb();
    try {
      const { subjectId } = await seedAlgorithmsWedP1(db);
      await setException(db, '2026-12-09', 1, subjectId, 'absent');
      await addExamPeriod(db, 'Quiz 1', '2026-12-09', '2026-12-09');

      const agg = await calculateAggregate(db, '2026-12-09');
      const perSub = await calculatePerSubject(db, '2026-12-09');
      const history = await getSubjectAttendanceHistory(db, '2026-12-09');

      expect(agg).toMatchObject({ totalAttended: 1, totalHeld: 1 });
      expect(perSub[0]).toMatchObject({ attended: 1, held: 1 });
      expect(history[subjectId].map((e) => ({ date: e.date, status: e.status }))).toEqual([
        { date: '2026-12-16', status: 'attended' },
      ]);

      // Removing exam restores original 1/2 with absent record intact
      const exams = await db.getAllAsync<{ id: number }>('SELECT id FROM ExamPeriods;');
      await deleteExamPeriod(db, exams[0].id);

      expect(await calculateAggregate(db, '2026-12-09')).toMatchObject({ totalAttended: 1, totalHeld: 2 });
      expect(await calculatePerSubject(db, '2026-12-09')).toEqual([
        expect.objectContaining({ attended: 1, held: 2 }),
      ]);

      // Overlapping exam ranges covering Dec 9-16 exclude each day once -> 0/0 without throwing
      await addExamPeriod(db, 'Exam A', '2026-12-09', '2026-12-13');
      await addExamPeriod(db, 'Exam B', '2026-12-11', '2026-12-16');
      expect(await calculateAggregate(db, '2026-12-09')).toMatchObject({ totalAttended: 0, totalHeld: 0 });
      expect(await calculatePerSubject(db, '2026-12-09')).toEqual([
        expect.objectContaining({ attended: 0, held: 0 }),
      ]);
    } finally {
      db.close();
    }
  });

  it('A3: supports prospective schedule changes and full-semester corrections without negative counts', async () => {
    const db = createInMemorySqliteDb();
    try {
      const { subjectId, slotId } = await seedAlgorithmsWedP1(db);
      await setException(db, '2026-12-09', 1, subjectId, 'absent');

      // Prospective deletion effective Dec 16 keeps Dec 9 absent -> 0/1
      await deleteSlotProspective(db, slotId, '2026-12-16');
      expect(await calculateAggregate(db, '2026-12-09')).toMatchObject({ totalAttended: 0, totalHeld: 1 });
      expect(await calculatePerSubject(db, '2026-12-09')).toEqual([
        expect.objectContaining({ attended: 0, held: 1 }),
      ]);

      // Prospective addition effective Dec 16 only counts Dec 16 -> 1/2
      const osId = await addSubject(db, 'OS', 'theory');
      await addSlot(db, 'Wednesday', 1, osId, { effectiveFrom: '2026-12-16' });
      const perSubAfterAdd = await calculatePerSubject(db, '2026-12-09');
      expect(perSubAfterAdd.find((s) => s.subjectId === osId)).toMatchObject({ attended: 1, held: 1 });
      expect(await calculateAggregate(db, '2026-12-09')).toMatchObject({ totalAttended: 1, totalHeld: 2 });

      // Full-semester deletion removes all occurrences; unmatched Dec 9 exception does NOT produce -1/0
      await deleteSlot(db, slotId);
      const osSlots = await getAllSlots(db);
      for (const sl of osSlots) await deleteSlot(db, sl.id);

      const finalAgg = await calculateAggregate(db, '2026-12-09');
      const finalSub = await calculatePerSubject(db, '2026-12-09');
      expect(finalAgg).toMatchObject({ totalAttended: 0, totalHeld: 0 });
      expect(finalSub.every((s) => s.attended === 0 && s.held === 0)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('A4: unified import is idempotent, detects period conflicts, and rolls back on mid-write failure', async () => {
    const db = createInMemorySqliteDb();
    try {
      const { subjectId } = await seedAlgorithmsWedP1(db);
      await setException(db, '2026-12-09', 1, subjectId, 'absent');

      const payload = validateTimetableJson(
        JSON.stringify({
          slots: [
            { day: 'Wednesday', period_number: 1, subject_raw: 'Algorithms', is_lab: false },
          ],
        })
      ).data!;

      // Repeating import identically produces 0 new subjects/slots and keeps 1/2
      const secondImport = await importTimetableData(db, payload);
      const thirdImport = await importTimetableData(db, payload);
      expect(secondImport).toMatchObject({ importedSubjects: 0, addedSlots: 0, skippedDuplicates: 1 });
      expect(thirdImport).toMatchObject({ importedSubjects: 0, addedSlots: 0, skippedDuplicates: 1 });
      expect(await getAllSlots(db)).toHaveLength(1);
      expect(await calculateAggregate(db, '2026-12-09')).toMatchObject({ totalAttended: 1, totalHeld: 2 });

      // Adding a conflicting subject manually throws SlotConflictError
      const dbmsId = await addSubject(db, 'DBMS', 'theory');
      await expect(addSlot(db, 'Wednesday', 1, dbmsId)).rejects.toThrow(SlotConflictError);

      // Importing a conflicting subject reports conflict cleanly without writing new subjects/slots
      const conflictPayload = validateTimetableJson(
        JSON.stringify({
          slots: [
            { day: 'Wednesday', period_number: 1, subject_raw: 'Networks', is_lab: false },
            { day: 'Friday', period_number: 2, subject_raw: 'Compiler Design', is_lab: false },
          ],
        })
      ).data!;
      const conflictRes = await importTimetableData(db, conflictPayload, { onConflict: 'fail' });
      expect(conflictRes.conflicts).toHaveLength(1);
      expect((await getAllSubjects(db)).some((s) => s.name === 'Networks')).toBe(false);
      expect((await getAllSubjects(db)).some((s) => s.name === 'Compiler Design')).toBe(false);

      // Injected failure mid-import rolls back atomically; retry succeeds cleanly
      const originalRunAsync = db.runAsync.bind(db);
      let failNextSlotInsert = true;
      jest.spyOn(db, 'runAsync').mockImplementation(async (sql, ...params) => {
        if (failNextSlotInsert && typeof sql === 'string' && sql.includes('INSERT INTO TimetableSlots')) {
          failNextSlotInsert = false;
          throw new Error('Injected disk error');
        }
        return originalRunAsync(sql, ...params);
      });

      const newPayload = validateTimetableJson(
        JSON.stringify({
          slots: [{ day: 'Monday', period_number: 1, subject_raw: 'Graphics', is_lab: false }],
        })
      ).data!;

      await expect(importTimetableData(db, newPayload)).rejects.toThrow('Injected disk error');
      expect((await getAllSubjects(db)).some((s) => s.name === 'Graphics')).toBe(false);

      jest.restoreAllMocks();
      const retryRes = await importTimetableData(db, newPayload);
      expect(retryRes).toMatchObject({ importedSubjects: 1, addedSlots: 1 });
    } finally {
      db.close();
    }
  });

  it('A5: uses integer eligibility 4 * attended >= 3 * held and shared 2-decimal/zero display policy', () => {
    expect(isAttendanceEligible(38, 51)).toBe(false);
    expect(formatAttendancePercentage(38, 51)).toBe('74.51%');
    expect(formatAttendanceCsvPercentage(38, 51)).toBe('74.51');
    expect(calculateClassesNeeded(38, 51)).toBe(1);
    expect(calculateSafeBunks(38, 51)).toBe(-1);

    expect(isAttendanceEligible(39, 52)).toBe(true);
    expect(formatAttendancePercentage(39, 52)).toBe('75.00%');
    expect(formatAttendanceCsvPercentage(39, 52)).toBe('75.00');
    expect(calculateClassesNeeded(39, 52)).toBe(0);
    expect(calculateSafeBunks(39, 52)).toBe(0);

    expect(isAttendanceEligible(3, 4)).toBe(true);
    expect(formatAttendancePercentage(3, 4)).toBe('75.00%');

    expect(isAttendanceEligible(4, 5)).toBe(true);
    expect(formatAttendancePercentage(4, 5)).toBe('80.00%');

    expect(isAttendanceEligible(0, 0)).toBe(false);
    expect(formatAttendancePercentage(0, 0)).toBe('No classes held');
    expect(formatAttendanceCsvPercentage(0, 0)).toBe('No classes held');
    expect(calculateClassesNeeded(0, 0)).toBe(0);
    expect(calculateSafeBunks(0, 0)).toBe(0);
  });

  it('B2: separates dated manual adjustments from legacy offsets and scopes eligibility to semester window', async () => {
    const db = createInMemorySqliteDb();
    try {
      const { subjectId } = await seedAlgorithmsWedP1(db, '2026-12-09', '2026-12-16');
      await updateSubjectOffsets(db, subjectId, 1, 1); // Legacy undated offset
      const adjId = await addManualAdjustment(db, {
        subjectId,
        date: '2026-12-10',
        heldDelta: 1,
        attendedDelta: 1,
        actionType: 'add_held_attended',
        note: 'Makeup session',
      });

      // Legacy offset remains unchanged when dated adjustment is added
      const subjects = await getAllSubjects(db);
      expect(subjects[0].manual_held_offset).toBe(1);
      expect(subjects[0].manual_attended_offset).toBe(1);

      // Scheduled (2/2) + dated Dec 10 (1/1) + legacy (1/1) = 4/4
      expect(await calculatePerSubject(db)).toEqual([
        expect.objectContaining({ held: 4, attended: 4 }),
      ]);

      // Move semester_start past Dec 10 -> Dec 10 edit is excluded from totals & history
      await setSemesterStart(db, '2026-12-12');
      expect(await calculatePerSubject(db)).toEqual([
        expect.objectContaining({ held: 2, attended: 2 }), // Dec 16 (1/1) + legacy (1/1)
      ]);
      const movedHistory = await getSubjectAttendanceHistory(db);
      expect(movedHistory[subjectId].map((e) => e.date)).toEqual(['2026-12-16']);

      // Restore semester_start to Dec 9 -> Dec 10 edit is counted once again
      await setSemesterStart(db, '2026-12-09');
      expect(await calculatePerSubject(db)).toEqual([
        expect.objectContaining({ held: 4, attended: 4 }),
      ]);
      const restoredHistory = await getSubjectAttendanceHistory(db);
      expect(restoredHistory[subjectId].map((e) => e.date)).toEqual([
        '2026-12-16',
        '2026-12-10',
        '2026-12-09',
      ]);

      // Undoing dated adjustment reverts cleanly to 3/3 while preserving legacy 1/1
      await deleteManualAdjustment(db, adjId);
      expect(await calculatePerSubject(db)).toEqual([
        expect.objectContaining({ held: 3, attended: 3 }),
      ]);
    } finally {
      db.close();
    }
  });

  it('B3: imports two-period lab as a single per-session card with combined period timing', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      await setSemesterStart(db, '2026-12-09');
      await setSemesterEnd(db, '2026-12-16');
      await bulkInsertPeriodTimings(db, [
        { period_num: 2, start_time: '11:30', end_time: '13:00' },
        { period_num: 3, start_time: '14:00', end_time: '15:30' },
      ]);

      const parsed = validateTimetableJson(
        JSON.stringify({
          slots: [
            {
              day: 'Wednesday',
              period_number: 2,
              end_period_number: 3,
              subject_raw: 'DBMS Lab',
              is_lab: true,
            },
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

      // Counted once per session (2 Wednesdays = 2/2)
      expect(await calculatePerSubject(db)).toEqual([
        expect.objectContaining({ subjectName: 'DBMS Lab', held: 2, attended: 2 }),
      ]);
    } finally {
      db.close();
    }
  });

  it('B5: resetAllData clears all tables atomically and rolls back on failure', async () => {
    const db = createInMemorySqliteDb();
    try {
      const { subjectId } = await seedAlgorithmsWedP1(db);
      await setOnboardingComplete(db);
      await setException(db, '2026-12-09', 1, subjectId, 'absent');

      // Inject failure inside transaction
      const origExec = db.execAsync.bind(db);
      jest.spyOn(db, 'execAsync').mockRejectedValueOnce(new Error('Disk I/O failure'));
      await expect(resetAllData(db)).rejects.toThrow('Disk I/O failure');
      jest.restoreAllMocks();

      expect((await getPreferences(db)).onboarding_complete).toBe(1);
      expect(await getAllSubjects(db)).toHaveLength(1);

      await resetAllData(db);
      expect((await getPreferences(db)).onboarding_complete).toBe(0);
      expect(await getAllSubjects(db)).toHaveLength(0);
      expect(await getAllSlots(db)).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it('B8: verifies columns before advancing migration version, prevents duplicate exams, and recovers safely on retry', async () => {
    const db = createInMemorySqliteDb();
    try {
      // Simulate corrupted legacy V1 schema (version=1 without manual_*_offset columns, with pre-existing exam_start/end)
      await db.execAsync(`
        CREATE TABLE UserPreferences (
          id INTEGER PRIMARY KEY NOT NULL DEFAULT 1,
          calculation_mode TEXT NOT NULL DEFAULT 'aggregate',
          semester_start TEXT NOT NULL DEFAULT '2026-12-01',
          semester_end TEXT NOT NULL DEFAULT '',
          exam_start TEXT,
          exam_end TEXT,
          onboarding_complete INTEGER NOT NULL DEFAULT 1
        );
        INSERT INTO UserPreferences (id, exam_start, exam_end) VALUES (1, '2026-12-10', '2026-12-12');
        CREATE TABLE Subjects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'theory'
        );
        INSERT INTO Subjects (name, type) VALUES ('Legacy Subject', 'theory');
        CREATE TABLE TimetableSlots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          day_of_week TEXT NOT NULL,
          period_num INTEGER NOT NULL,
          subject_id INTEGER NOT NULL
        );
        INSERT INTO TimetableSlots (day_of_week, period_num, subject_id) VALUES ('Monday', 1, 1);
        INSERT INTO TimetableSlots (day_of_week, period_num, subject_id) VALUES ('Monday', 1, 1);
        PRAGMA user_version = 1;
      `);

      // Inject a failure during ExamPeriods creation and confirm version stays 1 and subjects remain
      const origRunAsync = db.runAsync.bind(db);
      jest.spyOn(db, 'runAsync').mockImplementationOnce(async (sql, ...params) => {
        if (typeof sql === 'string' && sql.includes('INSERT INTO ExamPeriods')) {
          throw new Error('Injected migration failure');
        }
        return origRunAsync(sql, ...params);
      });

      await expect(migrateDatabase(db)).rejects.toThrow('Injected migration failure');
      expect((await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;'))?.user_version).toBe(1);
      expect(await db.getAllAsync('SELECT * FROM Subjects;')).toHaveLength(1);

      jest.restoreAllMocks();

      // Retry succeeds, reaches user_version=7, repairs missing columns, deduplicates active slots, and keeps single exam
      await migrateDatabase(db);
      await migrateDatabase(db); // Idempotent re-run
      expect((await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;'))?.user_version).toBe(7);
      expect(await db.getAllAsync('SELECT * FROM ExamPeriods;')).toHaveLength(1);
      expect(await db.getAllAsync('SELECT * FROM TimetableSlots;')).toHaveLength(1);
      expect(await db.getAllAsync('SELECT * FROM Subjects;')).toEqual([
        expect.objectContaining({
          name: 'Legacy Subject',
          manual_held_offset: 0,
          manual_attended_offset: 0,
        }),
      ]);
    } finally {
      db.close();
    }
  });

  it('Bug 1 regression: migration preserves conflicting legacy subjects for resolution while deduplicating identical ones', async () => {
    const db = createInMemorySqliteDb();
    try {
      await db.execAsync(`
        CREATE TABLE UserPreferences (
          id INTEGER PRIMARY KEY NOT NULL DEFAULT 1,
          calculation_mode TEXT NOT NULL DEFAULT 'aggregate',
          semester_start TEXT NOT NULL DEFAULT '2026-12-09',
          semester_end TEXT NOT NULL DEFAULT '2026-12-16',
          onboarding_complete INTEGER NOT NULL DEFAULT 1
        );
        INSERT INTO UserPreferences (id) VALUES (1);
        CREATE TABLE Subjects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'theory',
          manual_held_offset INTEGER DEFAULT 0,
          manual_attended_offset INTEGER DEFAULT 0
        );
        INSERT INTO Subjects (name, type) VALUES ('Subject A', 'theory');
        INSERT INTO Subjects (name, type) VALUES ('Subject B', 'theory');
        INSERT INTO Subjects (name, type) VALUES ('Subject C', 'theory');
        CREATE TABLE PeriodTimings (
          period_num INTEGER PRIMARY KEY,
          start_time TEXT NOT NULL,
          end_time TEXT NOT NULL
        );
        INSERT INTO PeriodTimings (period_num, start_time, end_time) VALUES (1, '09:00', '10:00');
        INSERT INTO PeriodTimings (period_num, start_time, end_time) VALUES (2, '10:00', '11:00');
        CREATE TABLE TimetableSlots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          day_of_week TEXT NOT NULL,
          period_num INTEGER NOT NULL,
          end_period_num INTEGER,
          subject_id INTEGER NOT NULL,
          effective_from TEXT,
          effective_to TEXT
        );
        INSERT INTO TimetableSlots (day_of_week, period_num, subject_id) VALUES ('Monday', 1, 1);
        INSERT INTO TimetableSlots (day_of_week, period_num, subject_id) VALUES ('Monday', 1, 2);
        INSERT INTO TimetableSlots (day_of_week, period_num, subject_id) VALUES ('Monday', 2, 3);
        INSERT INTO TimetableSlots (day_of_week, period_num, subject_id) VALUES ('Monday', 2, 3);
        CREATE TABLE DailyExceptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          date TEXT NOT NULL,
          period_num INTEGER NOT NULL,
          subject_id INTEGER NOT NULL,
          status TEXT NOT NULL,
          UNIQUE(date, period_num, subject_id)
        );
        CREATE TABLE ExamPeriods (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          start_date TEXT NOT NULL,
          end_date TEXT NOT NULL,
          label TEXT DEFAULT ''
        );
        PRAGMA user_version = 3;
      `);

      await migrateDatabase(db);
      expect((await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;'))?.user_version).toBe(7);

      const slots = await getAllSlots(db);
      // Duplicate Subject C on Mon P2 deduplicated to 1; conflicting Subject A and Subject B on Mon P1 both preserved
      expect(slots).toHaveLength(3);
      const slotA = slots.find((s) => s.subject_name === 'Subject A')!;
      const slotB = slots.find((s) => s.subject_name === 'Subject B')!;
      const slotC = slots.find((s) => s.subject_name === 'Subject C')!;
      expect(slotA.needs_resolution).toBe(1);
      expect(slotB.needs_resolution).toBe(1);
      expect(slotC.needs_resolution).toBe(0);

      // Before resolution, both Subject A and Subject B remain visible and non-discarded
      const beforeStats = await calculatePerSubject(db);
      expect(beforeStats.find((s) => s.subjectName === 'Subject A')?.held).toBe(1);
      expect(beforeStats.find((s) => s.subjectName === 'Subject B')?.held).toBe(1);

      // Resolving in favor of Subject B prospectively preserves A before 2026-12-14 and keeps B cleanly afterward
      await resolveSlotConflict(db, slotB.id, 'prospective', '2026-12-14');
      const resolvedSlots = await getAllSlots(db);
      expect(resolvedSlots.find((s) => s.id === slotB.id)?.needs_resolution).toBe(0);
      expect(resolvedSlots.find((s) => s.id === slotA.id)?.effective_to).toBe('2026-12-13');

      // Also test retrospective conflict resolution on another pair of conflicting slots
      await db.runAsync(
        `INSERT INTO TimetableSlots (day_of_week, period_num, subject_id, needs_resolution) VALUES ('Tuesday', 1, 1, 1);`
      );
      await db.runAsync(
        `INSERT INTO TimetableSlots (day_of_week, period_num, subject_id, needs_resolution) VALUES ('Tuesday', 1, 2, 1);`
      );
      const tueKeep = (await getAllSlots(db)).find(
        (s) => s.day_of_week === 'Tuesday' && s.subject_name === 'Subject A'
      )!;
      await resolveSlotConflict(db, tueKeep.id, 'retrospective');
      const tueSlotsAfter = (await getAllSlots(db)).filter((s) => s.day_of_week === 'Tuesday');
      expect(tueSlotsAfter).toHaveLength(1);
      expect(tueSlotsAfter[0]).toMatchObject({ id: tueKeep.id, needs_resolution: 0 });
    } finally {
      db.close();
    }
  });

  it('Bug 2 regression: whole-semester replacement and deletion clean up earlier historical versions', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      await setSemesterStart(db, '2026-12-09');
      await setSemesterEnd(db, '2026-12-16');

      const idA = await addSubject(db, 'Subject A', 'theory');
      const idB = await addSubject(db, 'Subject B', 'theory');
      const idC = await addSubject(db, 'Subject C', 'theory');

      // 1. Assign A to Wed P1
      await addSlot(db, 'Wednesday', 1, idA);
      // 2. Replace with B From Today Onward (Dec 16)
      const slotBId = await addSlot(db, 'Wednesday', 1, idB, {
        effectiveFrom: '2026-12-16',
        onConflict: 'replace_prospective',
      });
      // 3. Replace with C for Whole Semester
      const slotCId = await addSlot(db, 'Wednesday', 1, idC, {
        effectiveFrom: null,
        onConflict: 'replace_retrospective',
      });

      const slots = await getAllSlots(db);
      expect(slots).toHaveLength(1);
      expect(slots[0]).toMatchObject({ id: slotCId, subject_id: idC, effective_from: null, effective_to: null });

      const stats = await calculatePerSubject(db);
      expect(stats.find((s) => s.subjectId === idA)).toMatchObject({ attended: 0, held: 0 });
      expect(stats.find((s) => s.subjectId === idB)).toMatchObject({ attended: 0, held: 0 });
      expect(stats.find((s) => s.subjectId === idC)).toMatchObject({ attended: 2, held: 2 });

      const history = await getSubjectAttendanceHistory(db);
      expect(history[idC].map((e) => e.date)).toEqual(['2026-12-16', '2026-12-09']);
      expect(history[idA] ?? []).toEqual([]);
      expect(history[idB] ?? []).toEqual([]);

      // Also verify non-conflicting whole-semester addition works on a free period
      const tueSlotId = await addSlot(db, 'Tuesday', 2, idB, { effectiveFrom: null });
      const tueSlot = (await getAllSlots(db)).find((s) => s.id === tueSlotId)!;
      expect(tueSlot.effective_from).toBeNull();

      // Whole-semester deletion removes only that logical class while preserving historical Subject C
      await addSlot(db, 'Wednesday', 1, idB, {
        effectiveFrom: '2026-12-16',
        onConflict: 'replace_prospective',
      });
      const latestWedB = (await getAllSlots(db)).find(
        (s) => s.day_of_week === 'Wednesday' && s.effective_to === null
      )!;
      expect(latestWedB.id).not.toBe(slotBId);
      await deleteSlotWholeSemester(db, latestWedB.id);
      const wedAfterDelete = (await getAllSlots(db)).filter((s) => s.day_of_week === 'Wednesday');
      expect(wedAfterDelete.map((s) => s.subject_id)).toEqual([idC]);
      await deleteSlotWholeSemester(db, slotCId);
      expect((await getAllSlots(db)).filter((s) => s.day_of_week === 'Wednesday')).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it('Bug 3 regression: multi-period labs reject overlapping period ranges across imports and manual entry', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      await setSemesterStart(db, '2026-12-09');
      await setSemesterEnd(db, '2026-12-16');

      // Overlapping slots in same payload rejected atomically
      const overlappingImport = validateTimetableJson(
        JSON.stringify({
          slots: [
            { day: 'Wednesday', period_number: 1, end_period_number: 2, subject_raw: 'Lab', is_lab: true },
            { day: 'Wednesday', period_number: 2, subject_raw: 'Mathematics', is_lab: false },
          ],
        })
      ).data!;
      await expect(importTimetableData(db, overlappingImport)).rejects.toThrow(/Conflicting overlapping slots/i);
      expect(await getAllSlots(db)).toHaveLength(0);

      // Import Lab P1-P2 first, then try importing Math P2
      const labPayload = validateTimetableJson(
        JSON.stringify({
          slots: [{ day: 'Wednesday', period_number: 1, end_period_number: 2, subject_raw: 'Lab', is_lab: true }],
        })
      ).data!;
      await importTimetableData(db, labPayload);

      const mathPayload = validateTimetableJson(
        JSON.stringify({
          slots: [{ day: 'Wednesday', period_number: 2, subject_raw: 'Mathematics', is_lab: false }],
        })
      ).data!;
      const conflictRes = await importTimetableData(db, mathPayload, { onConflict: 'fail' });
      expect(conflictRes.addedSlots).toBe(0);
      expect(conflictRes.conflicts).toHaveLength(1);
      expect(conflictRes.conflicts[0]).toMatchObject({
        day: 'Wednesday',
        periodNum: 2,
        existingSubjectName: 'Lab',
        incomingSubjectName: 'Mathematics',
      });

      // Manual entry also rejects overlap in either direction (P2 inside P1-P2, and P1-P3 over P2)
      const mathId = await addSubject(db, 'Mathematics', 'theory');
      await expect(addSlot(db, 'Wednesday', 2, mathId)).rejects.toThrow(SlotConflictError);
      await addSlot(db, 'Thursday', 2, mathId);
      const labId = (await getAllSubjects(db)).find((s) => s.name === 'Lab')!.id;
      await expect(
        addSlot(db, 'Thursday', 1, labId, { endPeriodNum: 3 })
      ).rejects.toThrow(SlotConflictError);

      // Non-overlapping P3 on Wednesday succeeds cleanly:
      // Lab (Wed P1-P2 x2) + Math (Wed P3 x2 + Thu P2 x1) = 5/5
      await addSlot(db, 'Wednesday', 3, mathId);
      expect(await calculateAggregate(db, '2026-12-09')).toMatchObject({ totalAttended: 5, totalHeld: 5 });
    } finally {
      db.close();
    }
  });

  it('Remaining Bug 1 regression: prospective conflict resolution preserves historical absences and dashboard parity', async () => {
    const db = createInMemorySqliteDb();
    try {
      await db.execAsync(`
        CREATE TABLE UserPreferences (
          id INTEGER PRIMARY KEY NOT NULL DEFAULT 1,
          calculation_mode TEXT NOT NULL DEFAULT 'aggregate',
          semester_start TEXT NOT NULL DEFAULT '2026-12-09',
          semester_end TEXT NOT NULL DEFAULT '2026-12-16',
          onboarding_complete INTEGER NOT NULL DEFAULT 1
        );
        INSERT INTO UserPreferences (id) VALUES (1);
        CREATE TABLE Subjects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'theory',
          manual_held_offset INTEGER DEFAULT 0,
          manual_attended_offset INTEGER DEFAULT 0
        );
        INSERT INTO Subjects (name, type) VALUES ('Subject A', 'theory');
        INSERT INTO Subjects (name, type) VALUES ('Subject B', 'theory');
        CREATE TABLE PeriodTimings (
          period_num INTEGER PRIMARY KEY,
          start_time TEXT NOT NULL,
          end_time TEXT NOT NULL
        );
        INSERT INTO PeriodTimings (period_num, start_time, end_time) VALUES (1, '09:00', '10:00');
        INSERT INTO PeriodTimings (period_num, start_time, end_time) VALUES (2, '10:00', '11:00');
        CREATE TABLE TimetableSlots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          day_of_week TEXT NOT NULL,
          period_num INTEGER NOT NULL,
          end_period_num INTEGER,
          subject_id INTEGER NOT NULL,
          effective_from TEXT,
          effective_to TEXT
        );
        INSERT INTO TimetableSlots (day_of_week, period_num, subject_id) VALUES ('Wednesday', 1, 1);
        INSERT INTO TimetableSlots (day_of_week, period_num, subject_id) VALUES ('Wednesday', 1, 2);
        CREATE TABLE DailyExceptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          date TEXT NOT NULL,
          period_num INTEGER NOT NULL,
          subject_id INTEGER NOT NULL,
          status TEXT NOT NULL,
          UNIQUE(date, period_num, subject_id)
        );
        INSERT INTO DailyExceptions (date, period_num, subject_id, status) VALUES ('2026-12-09', 1, 2, 'absent');
        CREATE TABLE ExamPeriods (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          start_date TEXT NOT NULL,
          end_date TEXT NOT NULL,
          label TEXT DEFAULT ''
        );
        PRAGMA user_version = 3;
      `);

      await migrateDatabase(db);
      const slotB = (await getAllSlots(db)).find((s) => s.subject_name === 'Subject B')!;

      // Before resolution: Subject B is 1/2 (50.00%) and Dec 9 displays [Subject A, Subject B]
      expect(await calculatePerSubject(db)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ subjectName: 'Subject A', attended: 2, held: 2 }),
          expect.objectContaining({ subjectName: 'Subject B', attended: 1, held: 2 }),
        ])
      );
      expect((await getSlotsForDay(db, 'Wednesday', '2026-12-09')).map((s) => s.subject_name)).toEqual([
        'Subject A',
        'Subject B',
      ]);

      // Resolve Keep B -> From Today Onward (2026-12-16)
      await resolveSlotConflict(db, slotB.id, 'prospective', '2026-12-16');

      // Dec 16 displays ONLY B; Dec 9 preserves BOTH A and B with B's historical absence still counted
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
      const statA = statsAfter.find((s) => s.subjectName === 'Subject A')!;
      const statB = statsAfter.find((s) => s.subjectName === 'Subject B')!;
      expect(statA).toMatchObject({ attended: 1, held: 1 });
      expect(statB).toMatchObject({ attended: 1, held: 2 });
      expect(formatAttendancePercentage(statB.attended, statB.held)).toBe('50.00%');

      const history = await getSubjectAttendanceHistory(db);
      expect(history[statB.subjectId].map((e) => ({ date: e.date, status: e.status }))).toEqual([
        { date: '2026-12-16', status: 'attended' },
        { date: '2026-12-09', status: 'absent' },
      ]);
    } finally {
      db.close();
    }
  });

  it('Remaining Bug 2 regression: whole-semester replacement works on the currently active subject (manual & JSON)', async () => {
    // Path 1: Manual entry via addSlot
    const manualDb = createInMemorySqliteDb();
    try {
      await migrateDatabase(manualDb);
      await setSemesterStart(manualDb, '2026-12-09');
      await setSemesterEnd(manualDb, '2026-12-16');

      const idA = await addSubject(manualDb, 'Subject A', 'theory');
      const idB = await addSubject(manualDb, 'Subject B', 'theory');

      await addSlot(manualDb, 'Wednesday', 1, idA);
      await addSlot(manualDb, 'Wednesday', 1, idB, {
        effectiveFrom: '2026-12-16',
        onConflict: 'replace_prospective',
      });

      // Asking for whole-semester coverage when B starts 2026-12-16 should surface conflict on fail policy
      await expect(
        addSlot(manualDb, 'Wednesday', 1, idB, { effectiveFrom: null, onConflict: 'fail' })
      ).rejects.toThrow(SlotConflictError);

      // Confirming whole-semester replacement removes historical A and makes B cover whole semester
      await addSlot(manualDb, 'Wednesday', 1, idB, {
        effectiveFrom: null,
        onConflict: 'replace_retrospective',
      });

      expect(await getAllSlots(manualDb)).toEqual([
        expect.objectContaining({ subject_id: idB, effective_from: null, effective_to: null }),
      ]);
      const manualStats = await calculatePerSubject(manualDb);
      expect(manualStats.find((s) => s.subjectId === idA)).toMatchObject({ attended: 0, held: 0 });
      expect(manualStats.find((s) => s.subjectId === idB)).toMatchObject({ attended: 2, held: 2 });
    } finally {
      manualDb.close();
    }

    // Path 2: JSON import via importTimetableData
    const importDb = createInMemorySqliteDb();
    try {
      await migrateDatabase(importDb);
      await setSemesterStart(importDb, '2026-12-09');
      await setSemesterEnd(importDb, '2026-12-16');

      const payloadA = validateTimetableJson(
        JSON.stringify({
          slots: [{ day: 'Wednesday', period_number: 1, subject_raw: 'Subject A', is_lab: false }],
        })
      ).data!;
      const payloadB = validateTimetableJson(
        JSON.stringify({
          slots: [{ day: 'Wednesday', period_number: 1, subject_raw: 'Subject B', is_lab: false }],
        })
      ).data!;

      await importTimetableData(importDb, payloadA);
      await importTimetableData(importDb, payloadB, {
        effectiveFrom: '2026-12-16',
        onConflict: 'replace_prospective',
      });

      // Repeating "From Today" import stays idempotent without overwriting historical A
      const repeatToday = await importTimetableData(importDb, payloadB, {
        effectiveFrom: '2026-12-16',
        onConflict: 'fail',
      });
      expect(repeatToday).toMatchObject({ addedSlots: 0, skippedDuplicates: 1, conflicts: [] });

      // Importing B for the whole semester (effectiveFrom: null) surfaces conflict on fail policy
      const failWhole = await importTimetableData(importDb, payloadB, {
        effectiveFrom: null,
        onConflict: 'fail',
      });
      expect(failWhole.addedSlots).toBe(0);
      expect(failWhole.skippedDuplicates).toBe(0);
      expect(failWhole.conflicts.length).toBeGreaterThanOrEqual(1);

      // Confirming whole-semester replacement cleans A and replaces prospective B cleanly
      const applyWhole = await importTimetableData(importDb, payloadB, {
        effectiveFrom: null,
        onConflict: 'replace_retrospective',
      });
      expect(applyWhole).toMatchObject({
        addedSlots: 1,
        skippedDuplicates: 0,
        replacedSlots: 2,
        conflicts: [],
      });

      const importStats = await calculatePerSubject(importDb);
      expect(importStats.find((s) => s.subjectName === 'Subject A')).toMatchObject({ attended: 0, held: 0 });
      expect(importStats.find((s) => s.subjectName === 'Subject B')).toMatchObject({ attended: 2, held: 2 });
    } finally {
      importDb.close();
    }
  });
});
