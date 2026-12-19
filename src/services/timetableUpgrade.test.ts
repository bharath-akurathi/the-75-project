/**
 * Comprehensive unit & real-SQLite integration tests for the V2 Timetable Upgrade:
 * - Time intervals, weekday-occurrence intersection, and all 9 overlap cases
 * - Conflict resolution options & cascading previews
 * - 4 edit scopes (including temporary custom_range restoration) & Shift All
 * - Full AI replacement acceptance case (Mon Jan 18, 2027), subject matching, aliases, type mismatch & idempotency
 * - V5 -> V6 incremental SQLite migration, legacy lab unit preservation, exception mapping & rollback
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DatabaseSync } = require('node:sqlite');
import type { SQLiteDatabase } from 'expo-sqlite';
import { migrateDatabase } from '@/database/migrations';
import {
  addManualAdjustment,
  addSlot,
  addSubject,
  bulkInsertPeriodTimings,
  getAllSlots,
  getAllPeriodTimings,
  savePeriodTimingsTemplate,
  getAllSubjects,
  getExceptionsBetween,
  getSlotsForDay,
  resolveScheduleConflictAtomic,
  setException,
  setSemesterEnd,
  setSemesterStart,
  updateSlotRevision,
} from '@/database/queries';
import { calculateAggregate, calculatePerSubject } from '@/database/calculations';
import { validateTimetableJson } from '@/utils/jsonValidator';
import { buildEntireDataCsv } from '@/utils/csvExport';
import {
  buildConflictResolutionOptions,
  detectIntervalConflicts,
  validateShiftAllPeriods,
} from './conflictResolver';
import {
  resolveScopeDates,
  sortAndNumberDayRevisions,
  splitRevisionForEditRange,
  type ScheduleRevision,
} from './scheduleEngine';
import {
  applyTimetableImportPlan,
  planTimetableImport,
  revalidateAndApplyTimetableImport,
} from './timetableImport';

function bindArgs(params: unknown[]): any[] {
  if (params.length === 1 && Array.isArray(params[0])) return params[0];
  return params;
}

function createInMemorySqliteDb(): SQLiteDatabase & { close: () => void } {
  const nativeDb = new DatabaseSync(':memory:');
  let inTx = false;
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
      const row = stmt.get(...bindArgs(params));
      return (row as T | undefined) ?? null;
    },
    getAllAsync: async <T>(source: string, ...params: unknown[]): Promise<T[]> => {
      const stmt = nativeDb.prepare(source);
      return stmt.all(...bindArgs(params)) as T[];
    },
    withTransactionAsync: async (task: () => Promise<void>): Promise<void> => {
      if (inTx) {
        await task();
        return;
      }
      inTx = true;
      nativeDb.exec('BEGIN IMMEDIATE;');
      try {
        await task();
        nativeDb.exec('COMMIT;');
      } catch (err) {
        nativeDb.exec('ROLLBACK;');
        throw err;
      } finally {
        inTx = false;
      }
    },
    close: () => nativeDb.close(),
  };
  return db as unknown as SQLiteDatabase & { close: () => void };
}

describe('V2 Timetable Upgrade — Interval, Conflict, Scope & Import Suite', () => {
  describe('Time-interval overlap matrix & cascading conflict resolution', () => {
    const aaLab: ScheduleRevision = {
      id: 1,
      class_id: 'cls_aa',
      day_of_week: 'Monday',
      period_num: 1,
      end_period_num: null,
      start_minute: 10 * 60, // 10:00
      end_minute: 12 * 60, // 12:00
      subject_id: 1,
      subject_name: 'AA Lab',
      subject_type: 'lab',
      effective_from: '2027-01-01',
      effective_to: null,
      attendance_units: 1,
      needs_resolution: 0,
    };

    it('handles all 9 overlap cases accurately', () => {
      // 1. Mon 09:00-10:00 (adjacent before) -> Allow & renumber AA Lab to P2
      expect(
        detectIntervalConflicts(
          { day_of_week: 'Monday', start_minute: 9 * 60, end_minute: 10 * 60, effective_from: '2027-01-01', effective_to: null },
          [aaLab]
        )
      ).toHaveLength(0);
      const numbered = sortAndNumberDayRevisions([
        aaLab,
        { ...aaLab, id: 2, class_id: 'cls_dbms', start_minute: 9 * 60, end_minute: 10 * 60, subject_name: 'DBMS Lab' },
      ]);
      expect(numbered.map((n) => [n.subject_name, n.displayPeriodNum])).toEqual([
        ['DBMS Lab', 1],
        ['AA Lab', 2],
      ]);

      // 2. Mon 09:00-10:30 -> Flag 30m overlap
      const c2 = detectIntervalConflicts(
        { day_of_week: 'Monday', start_minute: 9 * 60, end_minute: 10 * 60 + 30, effective_from: null, effective_to: null },
        [aaLab]
      );
      expect(c2).toHaveLength(1);
      expect(c2[0].overlapMinutes).toBe(30);
      expect(c2[0].conflictKind).toBe('partial');

      // 3. Mon 10:00-12:00 -> Exact conflict
      const c3 = detectIntervalConflicts(
        { day_of_week: 'Monday', start_minute: 10 * 60, end_minute: 12 * 60, effective_from: null, effective_to: null },
        [aaLab]
      );
      expect(c3[0].conflictKind).toBe('exact');
      expect(c3[0].overlapMinutes).toBe(120);

      // 4. Mon 10:30-11:30 -> Contained conflict
      const c4 = detectIntervalConflicts(
        { day_of_week: 'Monday', start_minute: 10 * 60 + 30, end_minute: 11 * 60 + 30, effective_from: null, effective_to: null },
        [aaLab]
      );
      expect(c4[0].conflictKind).toBe('contained');

      // 5. Mon 09:00-13:00 -> Covering conflict
      const c5 = detectIntervalConflicts(
        { day_of_week: 'Monday', start_minute: 9 * 60, end_minute: 13 * 60, effective_from: null, effective_to: null },
        [aaLab]
      );
      expect(c5[0].conflictKind).toBe('covering');

      // 6. Mon 11:30-13:00 -> Flag 30m overlap
      const c6 = detectIntervalConflicts(
        { day_of_week: 'Monday', start_minute: 11 * 60 + 30, end_minute: 13 * 60, effective_from: null, effective_to: null },
        [aaLab]
      );
      expect(c6[0].overlapMinutes).toBe(30);

      // 7. Mon 12:00-13:00 (adjacent after) -> Allow
      expect(
        detectIntervalConflicts(
          { day_of_week: 'Monday', start_minute: 12 * 60, end_minute: 13 * 60, effective_from: null, effective_to: null },
          [aaLab]
        )
      ).toHaveLength(0);

      // 8. Tue 10:00-12:00 (different weekday) -> Allow
      expect(
        detectIntervalConflicts(
          { day_of_week: 'Tuesday', start_minute: 10 * 60, end_minute: 12 * 60, effective_from: null, effective_to: null },
          [aaLab]
        )
      ).toHaveLength(0);

      // 9. Same weekday & time, shared range Tue Jan 19 - Fri Jan 22 has NO Monday -> Allow
      expect(
        detectIntervalConflicts(
          { day_of_week: 'Monday', start_minute: 10 * 60, end_minute: 12 * 60, effective_from: '2027-01-19', effective_to: '2027-01-22' },
          [aaLab]
        )
      ).toHaveLength(0);
    });

    it('detects cascading conflicts when shifting AA Lab into OS 12:00-13:00', () => {
      const osClass: ScheduleRevision = {
        ...aaLab,
        id: 2,
        class_id: 'cls_os',
        subject_id: 2,
        subject_name: 'OS',
        subject_type: 'theory',
        start_minute: 12 * 60,
        end_minute: 13 * 60,
      };
      const all = [aaLab, osClass];
      const conflict = detectIntervalConflicts(
        { day_of_week: 'Monday', start_minute: 9 * 60, end_minute: 10 * 60 + 30, effective_from: null, effective_to: null },
        all
      )[0];

      const options = buildConflictResolutionOptions(
        {
          day_of_week: 'Monday',
          subjectName: 'DBMS Lab',
          start_minute: 9 * 60,
          end_minute: 10 * 60 + 30,
          effective_from: null,
          effective_to: null,
        },
        conflict,
        all
      );

      const shiftAfter = options.find((o) => o.id === `shift-ex-after-${aaLab.id}`)!;
      expect(shiftAfter.isValid).toBe(false);
      expect(shiftAfter.cascadeConflicts).toHaveLength(1);
      expect(shiftAfter.cascadeConflicts[0].existingRevision.subject_name).toBe('OS');

      const shortenIncoming = options.find((o) => o.id === `shorten-in-end-${aaLab.id}`)!;
      expect(shortenIncoming.isValid).toBe(true);
      expect(shortenIncoming.updatedIncoming).toEqual({ start_minute: 9 * 60, end_minute: 10 * 60 });
    });
  });

  describe('Scopes, temporary custom range splitting & Shift All', () => {
    it('splits revision around custom_range so original schedule is restored afterward', () => {
      const split = splitRevisionForEditRange(
        { effective_from: '2027-01-01', effective_to: null },
        '2027-01-18',
        '2027-01-24'
      );
      expect(split.before).toEqual({ effective_from: '2027-01-01', effective_to: '2027-01-17' });
      expect(split.after).toEqual({ effective_from: '2027-01-25', effective_to: null });
      expect(resolveScopeDates('custom_range', '2027-01-10', '2027-01-18', '2027-01-24')).toEqual({
        type: 'custom_range',
        effectiveFrom: '2027-01-18',
        effectiveTo: '2027-01-24',
      });
    });

    it('shifts all periods by +30m and rejects boundary overflows', () => {
      const revs: ScheduleRevision[] = [
        {
          id: 1,
          class_id: 'cls_1',
          day_of_week: 'Monday',
          period_num: 1,
          end_period_num: null,
          start_minute: 9 * 60,
          end_minute: 10 * 60,
          subject_id: 1,
          subject_name: 'OS',
          subject_type: 'theory',
          effective_from: null,
          effective_to: null,
          attendance_units: 1,
          needs_resolution: 0,
        },
      ];
      const okPlan = validateShiftAllPeriods({
        weekdays: ['Monday'],
        effectiveFrom: null,
        effectiveTo: null,
        deltaMinutes: 30,
        allRevisions: revs,
      });
      expect(okPlan.valid).toBe(true);
      expect(okPlan.updates[0]).toMatchObject({ newStartMinute: 9 * 60 + 30, newEndMinute: 10 * 60 + 30 });

      const badPlan = validateShiftAllPeriods({
        weekdays: ['Monday'],
        effectiveFrom: null,
        effectiveTo: null,
        deltaMinutes: -600,
        allRevisions: revs,
      });
      expect(badPlan.valid).toBe(false);
      expect(badPlan.boundaryErrors.length).toBeGreaterThan(0);
    });
  });

  describe('Full AI Timetable Replacement & V5->V6 Migration (real SQLite)', () => {
    it('executes the Jan 18 replacement acceptance case preserving subject IDs, class_id marks, aliases & idempotency', async () => {
      const db = createInMemorySqliteDb();
      try {
        await migrateDatabase(db);
        await setSemesterStart(db, '2027-01-11');
        await setSemesterEnd(db, '2027-01-22');

        const aaLabId = await addSubject(db, 'AA Lab', 'lab');
        const osId = await addSubject(db, 'OS', 'theory');
        const cnId = await addSubject(db, 'CN', 'theory');
        const advAlgId = await addSubject(db, 'Advanced Algorithms', 'theory');

        await addSlot(db, 'Monday', 1, aaLabId, { startMinute: 10 * 60, endMinute: 12 * 60 });
        await addSlot(db, 'Monday', 2, osId, { startMinute: 12 * 60, endMinute: 13 * 60 });
        await addSlot(db, 'Friday', 1, cnId, { startMinute: 14 * 60, endMinute: 15 * 60 });
        await addSlot(db, 'Tuesday', 1, advAlgId, { startMinute: 9 * 60, endMinute: 10 * 60 });

        const monBefore = await getSlotsForDay(db, 'Monday', '2027-01-11');
        const aaLabBeforeClassId = monBefore.find((s) => s.subject_id === aaLabId)!.class_id!;
        const osBeforeClassId = monBefore.find((s) => s.subject_id === osId)!.class_id!;

        // Mark OS absent on Jan 11 (before replacement)
        await setException(db, '2027-01-11', 2, osId, 'absent', {
          classId: osBeforeClassId,
          startMinute: 12 * 60,
          endMinute: 13 * 60,
          units: 1,
        });

        // Parse v2 replacement JSON with abbreviation "AA"
        const parsed = validateTimetableJson(
          JSON.stringify({
            version: 2,
            days: [
              { day: 'Monday', status: 'classes' },
              { day: 'Tuesday', status: 'classes' },
              { day: 'Wednesday', status: 'classes' },
              { day: 'Thursday', status: 'classes' },
              { day: 'Friday', status: 'free' },
              { day: 'Saturday', status: 'free' },
            ],
            schedule: [
              { day: 'Monday', subject_raw: 'DBMS Lab', is_lab: true, start_time: '09:00', end_time: '10:00' },
              { day: 'Monday', subject_raw: 'AA Lab', is_lab: true, start_time: '10:00', end_time: '12:00' },
              { day: 'Tuesday', subject_raw: 'AA', is_lab: false, start_time: '09:00', end_time: '10:00' },
              { day: 'Wednesday', subject_raw: 'OS', is_lab: false, start_time: '11:00', end_time: '12:00' },
              { day: 'Thursday', subject_raw: 'DBMS Lab', is_lab: true, start_time: '14:00', end_time: '15:00' },
            ],
          })
        );
        expect(parsed.valid).toBe(true);

        const scope = resolveScopeDates('from_date', '2027-01-15', '2027-01-18');
        const initialPlan = planTimetableImport({
          data: parsed.data!,
          mode: 'replace',
          scope,
          supersedeFuture: false,
          existingSubjects: await getAllSubjects(db),
          existingAliases: [],
          existingSlots: await getAllSlots(db),
          periodTimings: [],
          exceptions: await getExceptionsBetween(db, '2027-01-01', '2027-12-31'),
        });

        // "AA" triggers abbreviation review against "Advanced Algorithms"
        expect(initialPlan.canConfirm).toBe(false);
        expect(initialPlan.subjectReviews).toHaveLength(1);
        expect(initialPlan.subjectReviews[0].candidates.map((c) => c.id)).toContain(advAlgId);

        // User confirms AA -> Advanced Algorithms (with alias saved)
        const approvedPlan = planTimetableImport({
          data: parsed.data!,
          mode: 'replace',
          scope,
          supersedeFuture: false,
          existingSubjects: await getAllSubjects(db),
          existingAliases: [],
          existingSlots: await getAllSlots(db),
          periodTimings: [],
          exceptions: await getExceptionsBetween(db, '2027-01-01', '2027-12-31'),
          resolvedSubjectsMap: {
            aa: { action: 'reuse', subjectId: advAlgId, saveAlias: true },
          },
        });
        expect(approvedPlan.canConfirm).toBe(true);
        expect(approvedPlan.summary.newSubjectsCount).toBe(1); // ONE DBMS Lab subject
        await applyTimetableImportPlan(db, approvedPlan);

        // Check subjects: 4 existing + 1 DBMS Lab = 5 (no duplicate AA!)
        const subjectsAfter = await getAllSubjects(db);
        expect(subjectsAfter).toHaveLength(5);

        // Jan 11 (before Jan 18) still shows old Mon schedule
        const monJan11 = await getSlotsForDay(db, 'Monday', '2027-01-11');
        expect(monJan11.map((s) => s.subject_name)).toEqual(['AA Lab', 'OS']);

        // Jan 18 onward: Mon shows DBMS Lab (P1) then AA Lab (P2), preserving AA Lab class_id
        const monJan18 = await getSlotsForDay(db, 'Monday', '2027-01-18');
        expect(monJan18.map((s) => s.subject_name)).toEqual(['DBMS Lab', 'AA Lab']);
        expect(monJan18[1].class_id).toBe(aaLabBeforeClassId);

        // Wed Jan 20 shows OS preserving osBeforeClassId; Fri Jan 22 has CN retired
        const wedJan20 = await getSlotsForDay(db, 'Wednesday', '2027-01-20');
        expect(wedJan20[0].subject_id).toBe(osId);
        expect(wedJan20[0].class_id).toBe(osBeforeClassId);
        expect(await getSlotsForDay(db, 'Friday', '2027-01-22')).toHaveLength(0);

        // DBMS Lab has TWO distinct class_ids (Mon and Thu)
        const thuJan21 = await getSlotsForDay(db, 'Thursday', '2027-01-21');
        expect(monJan18[0].class_id).not.toBe(thuJan21[0].class_id);

        // OS Jan 11 absence preserved: Jan 11 (0/1) + Jan 20 (1/1) => 1/2
        jest.useFakeTimers();
        jest.setSystemTime(new Date(2027, 0, 22, 12, 0, 0));
        const stats = await calculatePerSubject(db);
        jest.useRealTimers();
        expect(stats.find((s) => s.subjectId === osId)).toMatchObject({ attended: 1, held: 2 });
        // CN ran Jan 15 (1/1) and was retired Jan 18 -> still 1/1!
        expect(stats.find((s) => s.subjectId === cnId)).toMatchObject({ attended: 1, held: 1 });

        // CSV includes ## SCHEDULE REVISIONS with class_id & units
        const csv = buildEntireDataCsv({
          exportedAt: '2027-01-22',
          preferences: {
            id: 1,
            calculation_mode: 'per_subject',
            semester_start: '2027-01-11',
            semester_end: '2027-01-22',
            exam_start: null,
            exam_end: null,
            onboarding_complete: 1,
          },
          subjects: subjectsAfter,
          subjectStats: stats,
          periodTimings: [],
          slots: await getAllSlots(db),
          examPeriods: [],
          exceptions: await getExceptionsBetween(db, '2027-01-01', '2027-12-31'),
          attendanceLog: [],
        });
        expect(csv).toContain('## SCHEDULE REVISIONS');
        expect(csv).toContain(osBeforeClassId);
      } finally {
        db.close();
      }
    });

    it('upgrades V5 DB to V6 preserving legacy lab 1-unit weighting, mapping exceptions & rolling back on error', async () => {
      const db = createInMemorySqliteDb();
      try {
        await db.execAsync(`
          CREATE TABLE UserPreferences (
            id INTEGER PRIMARY KEY NOT NULL DEFAULT 1,
            calculation_mode TEXT NOT NULL DEFAULT 'per_subject',
            semester_start TEXT NOT NULL DEFAULT '2026-12-07',
            semester_end TEXT NOT NULL DEFAULT '2026-12-16',
            exam_start TEXT,
            exam_end TEXT,
            onboarding_complete INTEGER NOT NULL DEFAULT 1
          );
          INSERT INTO UserPreferences (id) VALUES (1);
          CREATE TABLE PeriodTimings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            period_num INTEGER NOT NULL UNIQUE,
            start_time TEXT NOT NULL,
            end_time TEXT NOT NULL
          );
          INSERT INTO PeriodTimings (period_num, start_time, end_time) VALUES (1, '09:00', '10:00');
          INSERT INTO PeriodTimings (period_num, start_time, end_time) VALUES (2, '10:00', '11:00');
          INSERT INTO PeriodTimings (period_num, start_time, end_time) VALUES (3, '11:00', '12:00');
          CREATE TABLE Subjects (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            type TEXT NOT NULL DEFAULT 'theory',
            manual_held_offset INTEGER NOT NULL DEFAULT 0,
            manual_attended_offset INTEGER NOT NULL DEFAULT 0
          );
          INSERT INTO Subjects (id, name, type) VALUES (1, 'DBMS Lab', 'lab');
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
          INSERT INTO TimetableSlots (id, day_of_week, period_num, end_period_num, subject_id) VALUES (10, 'Monday', 2, 3, 1);
          CREATE TABLE DailyExceptions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT NOT NULL,
            period_num INTEGER NOT NULL,
            subject_id INTEGER NOT NULL,
            status TEXT NOT NULL,
            UNIQUE(date, period_num, subject_id)
          );
          INSERT INTO DailyExceptions (date, period_num, subject_id, status) VALUES ('2026-12-07', 2, 1, 'absent');
          PRAGMA user_version = 5;
        `);

        // Force failure mid-migration and confirm rollback
        const origExec = db.execAsync;
        jest.spyOn(db, 'execAsync').mockImplementation(async (sql: string) => {
          if (sql.includes('PRAGMA user_version = 6')) {
            throw new Error('Simulated V6 verification failure');
          }
          return origExec(sql);
        });
        await expect(migrateDatabase(db)).rejects.toThrow('Simulated V6 verification failure');
        expect((await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;'))?.user_version).toBe(5);

        jest.restoreAllMocks();
        await migrateDatabase(db);
        expect((await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;'))?.user_version).toBe(6);

        const slots = await getAllSlots(db);
        expect(slots).toHaveLength(1);
        expect(slots[0].start_minute).toBe(10 * 60);
        expect(slots[0].end_minute).toBe(12 * 60);
        expect(slots[0].attendance_units).toBe(1); // 2-period lab remains 1 unit!
        expect(slots[0].class_id).toBeTruthy();

        const exRows = await getExceptionsBetween(db, '2026-12-01', '2026-12-31');
        expect(exRows[0].class_id).toBe(slots[0].class_id);

        const agg = await calculateAggregate(db);
        expect(agg).toMatchObject({ totalAttended: 1, totalHeld: 2 }); // Dec 7 absent, Dec 14 attended
      } finally {
        db.close();
      }
    });
  });

  describe('Bugs 1–8 Regressions & Live-DB Revalidation (real SQLite)', () => {
    it('Bug 1: distinguishes multiple classes of the same subject on the same weekday with period_num=0', async () => {
      const db = createInMemorySqliteDb();
      try {
        await migrateDatabase(db);
        await setSemesterStart(db, '2026-12-14');
        await setSemesterEnd(db, '2026-12-14');

        const netId = await addSubject(db, 'Networks', 'theory');
        await addSlot(db, 'Monday', 0, netId, { startMinute: 9 * 60, endMinute: 10 * 60 });
        await addSlot(db, 'Monday', 0, netId, { startMinute: 11 * 60, endMinute: 12 * 60 });

        const monSlots = await getSlotsForDay(db, 'Monday', '2026-12-14');
        expect(monSlots).toHaveLength(2);
        // Mark P1 (09:00) absent, leave P2 (11:00) present
        await setException(db, '2026-12-14', 0, netId, 'absent', {
          classId: monSlots[0].class_id,
          startMinute: 9 * 60,
          endMinute: 10 * 60,
          units: 1,
        });

        jest.useFakeTimers();
        jest.setSystemTime(new Date(2026, 11, 14, 15, 0, 0));
        const stats = await calculatePerSubject(db);
        jest.useRealTimers();

        expect(stats[0]).toMatchObject({
          held: 2,
          attended: 1,
          percentage: 50,
          classesNeeded: 2,
        });
      } finally {
        db.close();
      }
    });

    it('Bug 2: prevents transferring attendance when replacing a subject whole-semester', async () => {
      const db = createInMemorySqliteDb();
      try {
        await migrateDatabase(db);
        await setSemesterStart(db, '2026-12-14');
        await setSemesterEnd(db, '2026-12-14');

        const netId = await addSubject(db, 'Networks', 'theory');
        const physId = await addSubject(db, 'Physics', 'theory');
        const slotId = await addSlot(db, 'Monday', 1, netId, {
          startMinute: 9 * 60,
          endMinute: 10 * 60,
        });
        const oldSlot = (await getAllSlots(db))[0];

        await setException(db, '2026-12-14', 1, netId, 'absent', {
          classId: oldSlot.class_id,
          startMinute: 9 * 60,
          endMinute: 10 * 60,
        });

        await updateSlotRevision(
          db,
          slotId,
          { subjectId: physId, startMinute: 9 * 60, endMinute: 10 * 60 },
          { type: 'whole_semester', effectiveFrom: null, effectiveTo: null }
        );

        jest.useFakeTimers();
        jest.setSystemTime(new Date(2026, 11, 14, 15, 0, 0));
        const stats = await calculatePerSubject(db);
        jest.useRealTimers();

        expect(stats.find((s) => s.subjectId === netId)).toMatchObject({ held: 0, attended: 0 });
        expect(stats.find((s) => s.subjectId === physId)).toMatchObject({ held: 1, attended: 1 });
      } finally {
        db.close();
      }
    });

    it('Bug 3: enforces strict consistency between declared day status and schedule entries', () => {
      const missingClasses = validateTimetableJson(
        JSON.stringify({
          version: 2,
          days: [
            { day: 'Monday', status: 'classes' },
            { day: 'Tuesday', status: 'classes' },
          ],
          schedule: [
            { day: 'Monday', subject_raw: 'Networks', is_lab: false, start_time: '09:00', end_time: '10:00' },
          ],
        })
      );
      expect(missingClasses.valid).toBe(false);
      expect(missingClasses.error).toContain('Tuesday');

      const freeWithClasses = validateTimetableJson(
        JSON.stringify({
          version: 2,
          days: [{ day: 'Monday', status: 'free' }],
          schedule: [
            { day: 'Monday', subject_raw: 'Networks', is_lab: false, start_time: '09:00', end_time: '10:00' },
          ],
        })
      );
      expect(freeWithClasses.valid).toBe(false);
      expect(freeWithClasses.error).toContain('Monday');
    });

    it('Bug 4: requires explicit attendance reconciliation when moving a marked class off its date', async () => {
      const db = createInMemorySqliteDb();
      try {
        await migrateDatabase(db);
        await setSemesterStart(db, '2027-01-18');
        await setSemesterEnd(db, '2027-01-22');

        const netId = await addSubject(db, 'Networks', 'theory');
        await addSlot(db, 'Monday', 0, netId, { startMinute: 9 * 60, endMinute: 10 * 60 });
        const monSlot = (await getSlotsForDay(db, 'Monday', '2027-01-18'))[0];

        await setException(db, '2027-01-18', 0, netId, 'absent', {
          classId: monSlot.class_id,
          startMinute: 9 * 60,
          endMinute: 10 * 60,
        });

        const parsed = validateTimetableJson(
          JSON.stringify({
            version: 2,
            days: [
              { day: 'Monday', status: 'free' },
              { day: 'Tuesday', status: 'classes' },
              { day: 'Wednesday', status: 'free' },
              { day: 'Thursday', status: 'free' },
              { day: 'Friday', status: 'free' },
              { day: 'Saturday', status: 'free' },
            ],
            schedule: [
              { day: 'Tuesday', subject_raw: 'Networks', is_lab: false, start_time: '09:00', end_time: '10:00' },
            ],
          })
        );
        expect(parsed.valid).toBe(true);

        const baseArgs = {
          data: parsed.data!,
          mode: 'replace' as const,
          scope: resolveScopeDates('from_date', '2027-01-18', '2027-01-18'),
          supersedeFuture: false,
          existingSubjects: await getAllSubjects(db),
          existingAliases: [],
          existingSlots: await getAllSlots(db),
          periodTimings: [],
          exceptions: await getExceptionsBetween(db, '2027-01-01', '2027-12-31'),
        };

        // Unreconciled plan must block confirmation
        const blocked = planTimetableImport(baseArgs);
        expect(blocked.canConfirm).toBe(false);
        expect(blocked.affectedMarks).toHaveLength(1);

        // User chooses preserve_occurrences -> Jan 18 absence AND Jan 19 attendance both count (1/2)
        const reconciled = planTimetableImport({
          ...baseArgs,
          reconcileMarksMode: 'preserve_occurrences',
        });
        expect(reconciled.canConfirm).toBe(true);
        await applyTimetableImportPlan(db, reconciled);

        jest.useFakeTimers();
        jest.setSystemTime(new Date(2027, 0, 22, 15, 0, 0));
        const stats = await calculatePerSubject(db);
        jest.useRealTimers();

        expect(stats.find((s) => s.subjectId === netId)).toMatchObject({
          held: 2,
          attended: 1,
        });
      } finally {
        db.close();
      }
    });

    it('Bugs 5, 6 & 8: clamps new imports before protected future revisions, preserves units & honors per-slot dates', async () => {
      const db = createInMemorySqliteDb();
      try {
        await migrateDatabase(db);
        await setSemesterStart(db, '2027-01-18');
        await setSemesterEnd(db, '2027-02-15');

        const osId = await addSubject(db, 'OS', 'theory');
        const netId = await addSubject(db, 'Networks', 'theory');
        // Protected future revision starting Feb 1
        await addSlot(db, 'Monday', 0, osId, {
          effectiveFrom: '2027-02-01',
          startMinute: 9 * 60,
          endMinute: 10 * 60,
        });
        // Existing Networks with attendance_units = 2
        await addSlot(db, 'Monday', 0, netId, {
          effectiveFrom: '2027-01-01',
          effectiveTo: '2027-01-31',
          startMinute: 10 * 60,
          endMinute: 11 * 60,
          attendanceUnits: 2,
        });

        const parsed = validateTimetableJson(
          JSON.stringify({
            version: 2,
            days: [
              { day: 'Monday', status: 'classes' },
              { day: 'Tuesday', status: 'classes' },
              { day: 'Wednesday', status: 'free' },
              { day: 'Thursday', status: 'free' },
              { day: 'Friday', status: 'free' },
              { day: 'Saturday', status: 'free' },
            ],
            schedule: [
              // Bug 6: moved Networks omits attendance_units -> must preserve 2!
              { day: 'Monday', subject_raw: 'Networks', is_lab: false, start_time: '09:00', end_time: '10:00' },
              // Bug 8: per-slot temporary date range inside global scope
              { day: 'Tuesday', subject_raw: 'Workshop', is_lab: false, start_time: '14:00', end_time: '15:00', effective_from: '2027-01-19', effective_to: '2027-01-26' },
            ],
          })
        );
        expect(parsed.valid).toBe(true);

        const scope = resolveScopeDates('from_date', '2027-01-18', '2027-01-18');
        await revalidateAndApplyTimetableImport(db, {
          data: parsed.data!,
          mode: 'replace',
          scope,
          supersedeFuture: false,
        });

        const all = await getAllSlots(db);
        const movedNet = all.find((s) => s.subject_id === netId && s.effective_from === '2027-01-18')!;
        const workshop = all.find((s) => s.subject_name === 'Workshop')!;
        const futureOs = all.find((s) => s.subject_id === osId)!;

        // Bug 5: clamped to Jan 31 so zero overlap on Feb 1
        expect(movedNet.effective_to).toBe('2027-01-31');
        expect(futureOs.effective_from).toBe('2027-02-01');
        // Bug 6: unit weight preserved
        expect(movedNet.attendance_units).toBe(2);
        // Bug 8: per-slot effective dates preserved
        expect(workshop.effective_from).toBe('2027-01-19');
        expect(workshop.effective_to).toBe('2027-01-26');
      } finally {
        db.close();
      }
    });

    it('Bug 7: executes conflict resolution atomically and rolls back completely on failure', async () => {
      const db = createInMemorySqliteDb();
      try {
        await migrateDatabase(db);
        const aaId = await addSubject(db, 'AA Lab', 'lab');
        const dbmsId = await addSubject(db, 'DBMS Lab', 'lab');
        const osId = await addSubject(db, 'OS', 'theory');

        const aaSlotId = await addSlot(db, 'Monday', 0, aaId, {
          startMinute: 10 * 60,
          endMinute: 12 * 60,
        });
        await addSlot(db, 'Monday', 0, osId, {
          startMinute: 12 * 60,
          endMinute: 13 * 60,
        });

        // Attempting to shift AA Lab into OS 12:00-13:00 inside atomic resolver rolls back both edits!
        await expect(
          resolveScheduleConflictAtomic(db, {
            action: 'shift_existing',
            candidate: {
              editingSlotId: null,
              dayOfWeek: 'Monday',
              subjectId: dbmsId,
              startMinute: 9 * 60,
              endMinute: 10 * 60 + 30,
              units: 1,
              scope: { type: 'whole_semester', effectiveFrom: null, effectiveTo: null },
            },
            conflictingSlotId: aaSlotId,
            updatedExistingTimes: { start_minute: 10 * 60 + 30, end_minute: 12 * 60 + 30 },
          })
        ).rejects.toThrow(/rolled back/i);

        const slotsAfter = await getAllSlots(db);
        expect(slotsAfter).toHaveLength(2);
        expect(slotsAfter.find((s) => s.id === aaSlotId)?.start_minute).toBe(10 * 60);
      } finally {
        db.close();
      }
    });
  });
});

describe('Schedule revision boundaries', () => {
  const from = '2027-01-18';
  const next = '2027-01-25';
  const feb = '2027-02-01';
  const scope = resolveScopeDates('from_date', from, from);
  const row = { day: 'Monday', subject_raw: 'Networks', is_lab: false, start_time: '09:00', end_time: '10:00' };
  const times = { startMinute: 540, endMinute: 600 };
  let db: ReturnType<typeof createInMemorySqliteDb>;
  let net: number;
  let os: number;

  beforeEach(async () => {
    db = createInMemorySqliteDb();
    await migrateDatabase(db);
    net = await addSubject(db, 'Networks', 'theory');
    os = await addSubject(db, 'OS', 'theory');
  });
  afterEach(() => db.close());

  async function draft(entry: typeof row & { effective_from?: string; effective_to?: string }) {
    const parsed = validateTimetableJson(JSON.stringify({
      version: 2,
      days: ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'].map(day => ({
        day, status: day === entry.day ? 'classes' : 'free',
      })),
      schedule: [entry],
    }));
    if (!parsed.data) throw new Error(parsed.error);
    return planTimetableImport({
      data: parsed.data, mode: 'replace', scope, supersedeFuture: false,
      existingSubjects: await getAllSubjects(db), existingAliases: [],
      existingSlots: await getAllSlots(db), periodTimings: [],
      exceptions: await getExceptionsBetween(db, from, feb),
      reconcileMarksMode: 'preserve_occurrences',
    });
  }

  async function markedMonday() {
    const id = await addSlot(db, 'Monday', 0, net, times);
    const [slot] = await getAllSlots(db);
    await setException(db, from, 0, net, 'absent', { classId: slot.class_id });
    return id;
  }

  it('replacing a revision keeps absences on earlier revisions of that class', async () => {
    const id = await markedMonday();
    const later = await updateSlotRevision(db, id, { startMinute: 620, endMinute: 690 },
      { ...scope, effectiveFrom: next });
    await updateSlotRevision(db, later, { ...times, subjectId: os },
      { type: 'whole_semester', effectiveFrom: null, effectiveTo: null });
    expect(await getExceptionsBetween(db, from, from)).toMatchObject([{ subject_id: net, status: 'absent' }]);
  });

  it('a same-day time change retains one marked occurrence', async () => {
    await markedMonday();
    const plan = await draft({ ...row, start_time: '11:00', end_time: '12:00' });
    await applyTimetableImportPlan(db, plan);
    const slots = await getSlotsForDay(db, 'Monday', from);
    expect(slots).toHaveLength(1);
    expect(slots[0].start_minute).toBe(660);
    expect(await getExceptionsBetween(db, from, from)).toMatchObject([{ class_id: slots[0].class_id, status: 'absent' }]);
  });

  it('a future Friday meeting does not restore an obsolete Monday schedule', async () => {
    await addSlot(db, 'Monday', 0, net, times);
    await addSlot(db, 'Friday', 0, os, { ...times, effectiveFrom: feb });
    await applyTimetableImportPlan(db, await draft({ ...row, subject_raw: 'Physics' }));
    expect(await getSlotsForDay(db, 'Monday', feb)).toMatchObject([{ subject_name: 'Physics' }]);
    expect(await getSlotsForDay(db, 'Friday', '2027-02-05')).toMatchObject([{ subject_id: os }]);
  });

  it('an explicit end date shortens a matching meeting and repeat import is a no-op', async () => {
    await addSlot(db, 'Monday', 0, net, times);
    const entry = { ...row, effective_to: next };
    await applyTimetableImportPlan(db, await draft(entry));
    expect(await getSlotsForDay(db, 'Monday', next)).toHaveLength(1);
    expect(await getSlotsForDay(db, 'Monday', feb)).toHaveLength(0);
    expect((await draft(entry)).isNoOp).toBe(true);
  });

  it('rejects an incoming class starting exactly at a protected time boundary', async () => {
    await addSlot(db, 'Monday', 0, os, { ...times, effectiveFrom: feb });
    expect((await draft({ ...row, effective_from: feb })).canConfirm).toBe(false);
  });

  it('keeps a future revision of the same meeting even when its weekday changes', async () => {
    const id = await addSlot(db, 'Monday', 0, net, times);
    await updateSlotRevision(db, id, { ...times, dayOfWeek: 'Friday' }, { ...scope, effectiveFrom: feb });
    const entry = { ...row, start_time: '11:00', end_time: '12:00' };
    await applyTimetableImportPlan(db, await draft(entry));
    expect(await getSlotsForDay(db, 'Monday', next)).toMatchObject([{ start_minute: 660 }]);
    expect(await getSlotsForDay(db, 'Monday', feb)).toHaveLength(0);
    expect(await getSlotsForDay(db, 'Friday', '2027-02-05')).toMatchObject([{ subject_id: net }]);
  });

  it('does not lose marks outside a shortened date range', async () => {
    await markedMonday();
    const entry = { ...row, effective_from: next };
    await applyTimetableImportPlan(db, await draft(entry));
    expect(await getSlotsForDay(db, 'Monday', from)).toHaveLength(1);
    expect(await getExceptionsBetween(db, from, from)).toHaveLength(1);
    expect(await getSlotsForDay(db, 'Monday', next)).toHaveLength(1);
  });

  it('rolls back template and meeting times on collision with a custom class', async () => {
    await bulkInsertPeriodTimings(db, [{ period_num: 1, start_time: '09:00', end_time: '10:00' }]);
    await addSlot(db, 'Monday', 1, net, times);
    await addSlot(db, 'Monday', 0, os, { startMinute: 600, endMinute: 660 });
    await expect(savePeriodTimingsTemplate(db, [
      { period_num: 1, start_time: '09:30', end_time: '10:30' },
    ], null, { applyToExistingClasses: true })).rejects.toThrow(/overlap|conflict/i);
    expect((await getAllPeriodTimings(db))[0].start_time).toBe('09:00');
    expect(await getSlotsForDay(db, 'Monday', from)).toMatchObject([{start_minute:540}, {start_minute:600}]);
  });
});
