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
  ReconciliationRequiredError,
  addManualAdjustment,
  addSlot,
  addSubject,
  applyShiftAllPeriods,
  bulkInsertPeriodTimings,
  deleteSlotWholeSemester,
  getAllSlots,
  getAllPeriodTimings,
  savePeriodTimingsTemplate,
  getAllSubjects,
  getExceptionsBetween,
  getSlotsForDay,
  resolveScheduleConflictAtomic,
  retireSlotInScope,
  setException,
  setSemesterEnd,
  setSemesterStart,
  updateSlotRevision,
} from '@/database/queries';
import { calculateAggregate, calculatePerSubject, computeAttendanceReport } from '@/database/calculations';
import { validateTimetableJson } from '@/utils/jsonValidator';
import { buildEntireDataCsv } from '@/utils/csvExport';
import {
  buildConflictResolutionOptions,
  detectIntervalConflicts,
  validateShiftAllPeriods,
} from './conflictResolver';
import {
  clampScopeToRevision,
  resolveScopeDates,
  sortAndNumberDayRevisions,
  splitRevisionForEditRange,
  type ScheduleRevision,
} from './scheduleEngine';
import {
  PlanStaleError,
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
        expect((await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;'))?.user_version).toBe(7);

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

describe('Review regression suite — Bugs 1 to 10 (commit 7bf4111)', () => {
  it('Bug 1: deleting OS with Whole Semester preserves prior Networks revision at the same Monday time', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      const netId = await addSubject(db, 'Networks', 'theory');
      const osId = await addSubject(db, 'OS', 'theory');

      await addSlot(db, 'Monday', 0, netId, {
        effectiveFrom: null,
        effectiveTo: '2027-01-24',
        startMinute: 9 * 60,
        endMinute: 10 * 60,
      });
      const osSlotId = await addSlot(db, 'Monday', 0, osId, {
        effectiveFrom: '2027-01-25',
        effectiveTo: null,
        startMinute: 9 * 60,
        endMinute: 10 * 60,
      });

      await deleteSlotWholeSemester(db, osSlotId);

      const remaining = await getAllSlots(db);
      expect(remaining).toHaveLength(1);
      expect(remaining[0].subject_name).toBe('Networks');
      expect(remaining[0].effective_to).toBe('2027-01-24');
    } finally {
      db.close();
    }
  });

  it('Bug 2: Shift All intersects revision bounds without starting OS early or clearing Networks end date', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      await setSemesterStart(db, '2027-01-11');
      await setSemesterEnd(db, '2027-02-08');
      const netId = await addSubject(db, 'Networks', 'theory');
      const osId = await addSubject(db, 'OS', 'theory');

      await addSlot(db, 'Monday', 0, netId, {
        effectiveFrom: null,
        effectiveTo: '2027-01-24',
        startMinute: 9 * 60,
        endMinute: 10 * 60,
      });
      await addSlot(db, 'Monday', 0, osId, {
        effectiveFrom: '2027-01-25',
        effectiveTo: null,
        startMinute: 11 * 60,
        endMinute: 12 * 60,
      });

      const scope = resolveScopeDates('from_date', '2027-01-18', '2027-01-18');
      const slotsBefore = await getAllSlots(db);
      const plan = validateShiftAllPeriods({
        weekdays: ['Monday'],
        effectiveFrom: scope.effectiveFrom,
        effectiveTo: scope.effectiveTo,
        deltaMinutes: 30,
        allRevisions: slotsBefore.map((s) => ({
          id: s.id,
          class_id: s.class_id || `slot_${s.id}`,
          subject_id: s.subject_id,
          subject_name: s.subject_name,
          subject_type: s.subject_type === 'lab' ? 'lab' : 'theory',
          day_of_week: s.day_of_week,
          period_num: s.period_num,
          end_period_num: s.end_period_num,
          effective_from: s.effective_from,
          effective_to: s.effective_to,
          start_minute: s.start_minute ?? null,
          end_minute: s.end_minute ?? null,
          attendance_units: s.attendance_units ?? 1,
          needs_resolution: s.needs_resolution ?? 0,
        })),
      });
      expect(plan.valid).toBe(true);

      await applyShiftAllPeriods(db, plan, scope);

      // Jan 18 (Mon) should only have shifted Networks (not OS!)
      const jan18 = await getSlotsForDay(db, 'Monday', '2027-01-18');
      expect(jan18).toHaveLength(1);
      expect(jan18[0].subject_id).toBe(netId);
      expect(jan18[0].start_minute).toBe(9 * 60 + 30);
      expect(jan18[0].effective_to).toBe('2027-01-24');

      // Jan 11 (Mon before shift) retains original 09:00-10:00
      const jan11 = await getSlotsForDay(db, 'Monday', '2027-01-11');
      expect(jan11).toHaveLength(1);
      expect(jan11[0].start_minute).toBe(9 * 60);

      // Jan 25 (Mon) should have OS shifted 11:30-12:30 starting Jan 25 (not Jan 18)
      const jan25 = await getSlotsForDay(db, 'Monday', '2027-01-25');
      expect(jan25).toHaveLength(1);
      expect(jan25[0].subject_id).toBe(osId);
      expect(jan25[0].start_minute).toBe(11 * 60 + 30);
      expect(jan25[0].effective_from).toBe('2027-01-25');
    } finally {
      db.close();
    }
  });

  it('Bug 3: invalid custom shift date range throws explicitly rather than falling back', () => {
    expect(() =>
      resolveScopeDates('custom_range', '2027-01-18', '2027-01-25', '2027-01-18')
    ).toThrow(/before/i);
  });

  it('Bug 4 & Bug 6: manual move/retire prompts attendance reconciliation and preserves bounded revision ends', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      await setSemesterStart(db, '2027-01-18');
      await setSemesterEnd(db, '2027-02-01');
      const netId = await addSubject(db, 'Networks', 'theory');

      const slotId = await addSlot(db, 'Monday', 0, netId, {
        effectiveFrom: '2027-01-11',
        effectiveTo: '2027-01-24',
        startMinute: 9 * 60,
        endMinute: 10 * 60,
      });
      const [initial] = await getAllSlots(db);
      await setException(db, '2027-01-18', 0, netId, 'absent', {
        classId: initial.class_id,
      });

      const fromJan18 = resolveScopeDates('from_date', '2027-01-18', '2027-01-18');
      // Moving Monday -> Tuesday without reconcileMode must trigger ReconciliationRequiredError
      await expect(
        updateSlotRevision(
          db,
          slotId,
          { dayOfWeek: 'Tuesday', startMinute: 9 * 60, endMinute: 10 * 60 },
          fromJan18,
          { requireReconciliation: true }
        )
      ).rejects.toBeInstanceOf(ReconciliationRequiredError);

      // Reconciling with preserve_occurrences keeps Jan 18 Monday absence AND preserves Jan 24 end bound (Bug 6!)
      await updateSlotRevision(
        db,
        slotId,
        { dayOfWeek: 'Tuesday', startMinute: 9 * 60, endMinute: 10 * 60 },
        fromJan18,
        { requireReconciliation: true, reconcileMode: 'preserve_occurrences' }
      );

      const allAfterMove = await getAllSlots(db);
      const tuesdayRev = allAfterMove.find((s) => s.day_of_week === 'Tuesday')!;
      expect(tuesdayRev.effective_from).toBe('2027-01-18');
      expect(tuesdayRev.effective_to).toBe('2027-01-24'); // Bug 6: never extends past original effective_to

      // Past Jan 18 Monday occurrence & its absence still count cleanly!
      const report = computeAttendanceReport({
        semesterStart: '2027-01-18',
        semesterEnd: '2027-02-01',
        todayStr: '2027-01-18',
        subjects: await getAllSubjects(db),
        slots: allAfterMove,
        exceptions: await getExceptionsBetween(db, '2027-01-01', '2027-02-01'),
        examPeriods: [],
        manualAdjustments: [],
      });
      const netStats = report.subjectResults.find((s) => s.subjectId === netId)!;
      expect(netStats.held).toBe(1);
      expect(netStats.attended).toBe(0);

      // Retiring preserved Monday slot also requires reconciliation until reconciled
      const monPreserved = allAfterMove.find(
        (s) => s.day_of_week === 'Monday' && s.effective_from === '2027-01-18'
      )!;
      await expect(
        retireSlotInScope(db, monPreserved.id, fromJan18, {
          wholeSemesterDelete: true,
          requireReconciliation: true,
        })
      ).rejects.toBeInstanceOf(ReconciliationRequiredError);

      // Atomic conflict replacement over a marked slot also enforces reconciliation
      const osId = await addSubject(db, 'OS', 'theory');
      await expect(
        resolveScheduleConflictAtomic(db, {
          action: 'replace_existing',
          candidate: {
            editingSlotId: null,
            dayOfWeek: 'Monday',
            subjectId: osId,
            startMinute: 9 * 60,
            endMinute: 10 * 60,
            units: 1,
            scope: { type: 'whole_semester', effectiveFrom: null, effectiveTo: null },
          },
          conflictingSlotId: monPreserved.id,
          requireReconciliation: true,
        })
      ).rejects.toBeInstanceOf(ReconciliationRequiredError);
    } finally {
      db.close();
    }
  });

  it('Bug 5: AI import resolves same-name Theory and Lab entries independently', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      const theoryId = await addSubject(db, 'Networks', 'theory');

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
            { day: 'Monday', subject_raw: 'Networks', is_lab: false, start_time: '09:00', end_time: '10:00' },
            { day: 'Tuesday', subject_raw: 'Networks', is_lab: true, start_time: '14:00', end_time: '16:00' },
          ],
        })
      );
      expect(parsed.valid).toBe(true);

      const scope = { type: 'whole_semester' as const, effectiveFrom: null, effectiveTo: null };
      const initialPlan = planTimetableImport({
        data: parsed.data!,
        mode: 'merge',
        scope,
        supersedeFuture: false,
        existingSubjects: await getAllSubjects(db),
        existingAliases: [],
        existingSlots: await getAllSlots(db),
        periodTimings: [],
        exceptions: [],
      });

      const labPrompt = initialPlan.subjectReviews.find((p) => p.incomingType === 'lab');
      expect(labPrompt?.resolutionKey).toBe('networks::lab');

      // Resolving ONLY networks::lab to a separate lab subject must keep Monday Networks (theory) intact
      await revalidateAndApplyTimetableImport(db, {
        data: parsed.data!,
        mode: 'merge',
        scope,
        supersedeFuture: false,
        resolvedSubjectsMap: {
          'networks::lab': { action: 'create_new', name: 'Networks Lab', type: 'lab' },
        },
      });

      const mon = await getSlotsForDay(db, 'Monday', '2027-01-18');
      const tue = await getSlotsForDay(db, 'Tuesday', '2027-01-19');
      expect(mon[0].subject_id).toBe(theoryId);
      expect(mon[0].subject_name).toBe('Networks');
      expect(tue[0].subject_name).toBe('Networks Lab');
      expect(tue[0].subject_type).toBe('lab');
    } finally {
      db.close();
    }
  });

  it('Bug 7: revalidateAndApplyTimetableImport throws PlanStaleError when DB changes after preview approval', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      await addSubject(db, 'Networks', 'theory');
      const osId = await addSubject(db, 'OS', 'theory');

      const parsed = validateTimetableJson(
        JSON.stringify({
          version: 2,
          days: [
            { day: 'Monday', status: 'classes' },
            { day: 'Tuesday', status: 'free' },
            { day: 'Wednesday', status: 'free' },
            { day: 'Thursday', status: 'free' },
            { day: 'Friday', status: 'free' },
            { day: 'Saturday', status: 'free' },
          ],
          schedule: [
            { day: 'Monday', subject_raw: 'Networks', is_lab: false, start_time: '09:00', end_time: '10:00' },
          ],
        })
      );
      const scope = { type: 'whole_semester' as const, effectiveFrom: null, effectiveTo: null };
      const approvedPlan = planTimetableImport({
        data: parsed.data!,
        mode: 'replace',
        scope,
        supersedeFuture: false,
        existingSubjects: await getAllSubjects(db),
        existingAliases: [],
        existingSlots: await getAllSlots(db),
        periodTimings: [],
        exceptions: [],
        confirmedFreeDays: ['Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
      });
      expect(approvedPlan.meetingsToRetire).toHaveLength(0);
      expect(approvedPlan.summary.retiredSessionsCount).toBe(0);

      // Concurrent mutation adds OS after preview was shown
      await addSlot(db, 'Tuesday', 0, osId, { startMinute: 10 * 60, endMinute: 11 * 60 });

      await expect(
        revalidateAndApplyTimetableImport(
          db,
          {
            data: parsed.data!,
            mode: 'replace',
            scope,
            supersedeFuture: false,
            confirmedFreeDays: ['Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
          },
          approvedPlan
        )
      ).rejects.toBeInstanceOf(PlanStaleError);

      // DB must remain untouched (Networks wasn't added yet and OS wasn't silently retired)
      const slotsAfter = await getAllSlots(db);
      expect(slotsAfter).toHaveLength(1);
      expect(slotsAfter[0].subject_id).toBe(osId);
    } finally {
      db.close();
    }
  });

  it('Bug 9 & Bug 10: rejects unconfigured period numbers when templates exist and flags missing legacy timings', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      await bulkInsertPeriodTimings(db, [{ period_num: 1, start_time: '09:00', end_time: '10:00' }]);
      const netId = await addSubject(db, 'Networks', 'theory');

      await expect(addSlot(db, 'Monday', 99, netId)).rejects.toThrow(/not configured/i);
    } finally {
      db.close();
    }

    // Legacy V5 database with a slot missing timing configuration upgrades with needs_resolution = 1
    const v5Db = createInMemorySqliteDb();
    try {
      await v5Db.execAsync(`
        PRAGMA user_version = 5;
        CREATE TABLE UserPreferences (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          calculation_mode TEXT NOT NULL DEFAULT 'aggregate',
          semester_start TEXT NOT NULL DEFAULT '',
          semester_end TEXT NOT NULL DEFAULT '',
          exam_start TEXT,
          exam_end TEXT,
          onboarding_complete INTEGER NOT NULL DEFAULT 1
        );
        INSERT INTO UserPreferences (id, calculation_mode, semester_start, semester_end, onboarding_complete)
        VALUES (1, 'per_subject', '2026-12-01', '', 1);
        CREATE TABLE PeriodTimings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          period_num INTEGER UNIQUE NOT NULL,
          start_time TEXT NOT NULL,
          end_time TEXT NOT NULL
        );
        CREATE TABLE Subjects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'theory',
          manual_held_offset INTEGER NOT NULL DEFAULT 0,
          manual_attended_offset INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO Subjects (id, name, type) VALUES (1, 'Legacy Unconfigured', 'theory');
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
        INSERT INTO TimetableSlots (id, day_of_week, period_num, subject_id) VALUES (1, 'Monday', 99, 1);
        CREATE TABLE DailyExceptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          date TEXT NOT NULL,
          period_num INTEGER NOT NULL,
          subject_id INTEGER NOT NULL,
          status TEXT NOT NULL
        );
        CREATE TABLE ExamPeriods (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          start_date TEXT NOT NULL,
          end_date TEXT NOT NULL
        );
        CREATE TABLE ManualAdjustments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          subject_id INTEGER NOT NULL,
          date TEXT NOT NULL,
          held_delta INTEGER NOT NULL DEFAULT 0,
          attended_delta INTEGER NOT NULL DEFAULT 0,
          action_type TEXT NOT NULL,
          note TEXT
        );
      `);

      await migrateDatabase(v5Db);
      const migratedSlots = await getAllSlots(v5Db);
      expect(migratedSlots).toHaveLength(1);
      expect(migratedSlots[0].start_minute).toBeNull();
      expect(migratedSlots[0].end_minute).toBeNull();
      expect(migratedSlots[0].needs_resolution).toBe(1);
    } finally {
      v5Db.close();
    }
  });
});

describe('Follow-up edge cases — 5 remaining fixes', () => {
  it('Bug 1: whole-semester deletion of a later revision checks marks on earlier revisions of the same class_id', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      const netId = await addSubject(db, 'Networks', 'theory');

      const rev1Id = await addSlot(db, 'Monday', 0, netId, {
        startMinute: 9 * 60,
        endMinute: 10 * 60,
      });
      const [rev1] = await getAllSlots(db);
      await setException(db, '2027-01-18', 0, netId, 'absent', {
        classId: rev1.class_id,
      });

      // Split into Rev 2 starting Jan 25 (same class_id, no marks on Rev 2 itself)
      const rev2Id = await updateSlotRevision(
        db,
        rev1Id,
        { startMinute: 11 * 60, endMinute: 12 * 60 },
        resolveScopeDates('from_date', '2027-01-25', '2027-01-25')
      );

      const wholeScope = { type: 'whole_semester' as const, effectiveFrom: null, effectiveTo: null };
      await expect(
        retireSlotInScope(db, rev2Id, wholeScope, {
          wholeSemesterDelete: true,
          requireReconciliation: true,
        })
      ).rejects.toBeInstanceOf(ReconciliationRequiredError);

      // Reconciling with preserve_occurrences removes Rev 2 while preserving Jan 18 occurrence
      await retireSlotInScope(db, rev2Id, wholeScope, {
        wholeSemesterDelete: true,
        requireReconciliation: true,
        reconcileMode: 'preserve_occurrences',
      });

      const slotsAfter = await getAllSlots(db);
      expect(slotsAfter).toHaveLength(1);
      expect(slotsAfter[0]).toMatchObject({
        class_id: rev1.class_id,
        effective_from: '2027-01-18',
        effective_to: '2027-01-18',
        start_minute: 9 * 60,
        end_minute: 10 * 60,
      });
    } finally {
      db.close();
    }
  });

  it('Bug 2: Preserve Recorded Dates retains exclusive ownership and does not flip absence to 100%', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      const netId = await addSubject(db, 'Networks', 'theory');
      const osId = await addSubject(db, 'OS', 'theory');

      const slotId = await addSlot(db, 'Monday', 0, netId, {
        startMinute: 9 * 60,
        endMinute: 10 * 60,
      });
      const [initial] = await getAllSlots(db);
      await setException(db, '2027-01-18', 0, netId, 'absent', {
        classId: initial.class_id,
      });

      await updateSlotRevision(
        db,
        slotId,
        { subjectId: osId, startMinute: 9 * 60, endMinute: 10 * 60 },
        { type: 'whole_semester', effectiveFrom: null, effectiveTo: null },
        { requireReconciliation: true, reconcileMode: 'preserve_occurrences' }
      );

      const subjects = await getAllSubjects(db);
      const slots = await getAllSlots(db);
      const exceptions = await getExceptionsBetween(db, '2027-01-01', '2027-02-01');

      // On Jan 18: Networks must be 0/1 (0%), and OS must NOT count on Jan 18
      const jan18Report = computeAttendanceReport({
        semesterStart: '2027-01-18',
        semesterEnd: '2027-01-25',
        todayStr: '2027-01-18',
        subjects,
        slots,
        exceptions,
        examPeriods: [],
        manualAdjustments: [],
      });
      expect(jan18Report.subjectResults.find((s) => s.subjectId === netId)).toMatchObject({
        held: 1,
        attended: 0,
        percentage: 0,
      });
      expect(jan18Report.subjectResults.find((s) => s.subjectId === osId)).toMatchObject({
        held: 0,
        attended: 0,
      });

      // On Jan 25: OS runs cleanly (1/1) while Networks remains 0/1
      const jan25Report = computeAttendanceReport({
        semesterStart: '2027-01-18',
        semesterEnd: '2027-01-25',
        todayStr: '2027-01-25',
        subjects,
        slots,
        exceptions,
        examPeriods: [],
        manualAdjustments: [],
      });
      expect(jan25Report.subjectResults.find((s) => s.subjectId === netId)).toMatchObject({
        held: 1,
        attended: 0,
      });
      expect(jan25Report.subjectResults.find((s) => s.subjectId === osId)).toMatchObject({
        held: 1,
        attended: 1,
      });
    } finally {
      db.close();
    }
  });

  it('Bug 3: clamping edit scope to existing revision bounds prevents false conflict and deletion of future OS', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      const netId = await addSubject(db, 'Networks', 'theory');
      const osId = await addSubject(db, 'OS', 'theory');

      const netSlotId = await addSlot(db, 'Monday', 0, netId, {
        effectiveFrom: null,
        effectiveTo: '2027-01-24',
        startMinute: 9 * 60,
        endMinute: 10 * 60,
      });
      await addSlot(db, 'Monday', 0, osId, {
        effectiveFrom: '2027-01-25',
        effectiveTo: null,
        startMinute: 11 * 60,
        endMinute: 12 * 60,
      });

      const allSlots = await getAllSlots(db);
      const netSlot = allSlots.find((s) => s.id === netSlotId)!;
      const rawScope = resolveScopeDates('from_date', '2027-01-18', '2027-01-18');
      const clampedScope = clampScopeToRevision(rawScope, netSlot);
      expect(clampedScope.effectiveFrom).toBe('2027-01-18');
      expect(clampedScope.effectiveTo).toBe('2027-01-24');

      const revisions: ScheduleRevision[] = allSlots.map((s) => ({
        id: s.id,
        class_id: s.class_id || `slot_${s.id}`,
        day_of_week: s.day_of_week,
        period_num: s.period_num,
        end_period_num: s.end_period_num,
        start_minute: s.start_minute ?? null,
        end_minute: s.end_minute ?? null,
        subject_id: s.subject_id,
        subject_name: s.subject_name,
        subject_type: s.subject_type === 'lab' ? 'lab' : 'theory',
        effective_from: s.effective_from,
        effective_to: s.effective_to,
        attendance_units: s.attendance_units ?? 1,
        needs_resolution: s.needs_resolution ?? 0,
      }));

      // Editing Networks to 11:00-12:00 starting Jan 18 must detect ZERO conflicts with OS (Jan 25+)
      const conflicts = detectIntervalConflicts(
        {
          day_of_week: 'Monday',
          start_minute: 11 * 60,
          end_minute: 12 * 60,
          effective_from: clampedScope.effectiveFrom,
          effective_to: clampedScope.effectiveTo,
        },
        revisions,
        new Set([netSlotId])
      );
      expect(conflicts).toHaveLength(0);

      await updateSlotRevision(
        db,
        netSlotId,
        { startMinute: 11 * 60, endMinute: 12 * 60 },
        clampedScope
      );

      const finalSlots = await getAllSlots(db);
      expect(finalSlots.some((s) => s.subject_id === osId && s.effective_from === '2027-01-25')).toBe(
        true
      );
      expect(finalSlots.some((s) => s.subject_id === netId && s.effective_to === '2027-01-24' && s.start_minute === 11 * 60)).toBe(
        true
      );
    } finally {
      db.close();
    }
  });

  it('Bug 4: import revalidation rejects concurrent status change on an affected attendance mark', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      const netId = await addSubject(db, 'Networks', 'theory');
      await addSlot(db, 'Monday', 0, netId, {
        startMinute: 9 * 60,
        endMinute: 10 * 60,
      });
      const [slot] = await getAllSlots(db);
      await setException(db, '2027-01-18', 0, netId, 'absent', {
        classId: slot.class_id,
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
      const scope = { type: 'whole_semester' as const, effectiveFrom: null, effectiveTo: null };
      const draftParams = {
        data: parsed.data!,
        mode: 'replace' as const,
        scope,
        supersedeFuture: false,
        confirmedFreeDays: ['Monday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as ('Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday')[],
        reconcileMarksMode: 'discard_marks' as const,
      };

      const approvedPlan = planTimetableImport({
        ...draftParams,
        existingSubjects: await getAllSubjects(db),
        existingAliases: [],
        existingSlots: await getAllSlots(db),
        periodTimings: [],
        exceptions: await getExceptionsBetween(db, '1900-01-01', '2999-12-31'),
      });
      expect(approvedPlan.discardExceptionIds).toHaveLength(1);

      // Mutate the exact same exception's status from absent -> cancelled (keeping same row ID!)
      await setException(db, '2027-01-18', 0, netId, 'cancelled', {
        classId: slot.class_id,
      });

      await expect(
        revalidateAndApplyTimetableImport(db, draftParams, approvedPlan)
      ).rejects.toBeInstanceOf(PlanStaleError);

      // Updated 'cancelled' exception must NOT have been deleted and Monday slot must stay intact
      const exAfter = await getExceptionsBetween(db, '2027-01-18', '2027-01-18');
      expect(exAfter).toHaveLength(1);
      expect(exAfter[0].status).toBe('cancelled');
      expect(await getAllSlots(db)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it('Bug 5: V7 migration repairs existing V6 DB with missing timings while preserving attendance history', async () => {
    const v6Db = createInMemorySqliteDb();
    try {
      await v6Db.execAsync(`
        PRAGMA user_version = 6;
        CREATE TABLE UserPreferences (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          calculation_mode TEXT NOT NULL DEFAULT 'aggregate',
          semester_start TEXT NOT NULL DEFAULT '2026-12-14',
          semester_end TEXT NOT NULL DEFAULT '2026-12-15',
          exam_start TEXT,
          exam_end TEXT,
          onboarding_complete INTEGER NOT NULL DEFAULT 1
        );
        INSERT INTO UserPreferences (id) VALUES (1);
        CREATE TABLE Subjects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'theory',
          manual_held_offset INTEGER NOT NULL DEFAULT 0,
          manual_attended_offset INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO Subjects (id, name, type) VALUES (1, 'Networks', 'theory');
        INSERT INTO Subjects (id, name, type) VALUES (2, 'OS', 'theory');
        CREATE TABLE PeriodTimings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          day_of_week TEXT,
          period_num INTEGER NOT NULL,
          start_time TEXT NOT NULL,
          end_time TEXT NOT NULL,
          start_minute INTEGER,
          end_minute INTEGER
        );
        INSERT INTO PeriodTimings (id, day_of_week, period_num, start_time, end_time, start_minute, end_minute)
        VALUES (1, NULL, 1, '09:00', '10:00', 540, 600);
        CREATE TABLE SubjectAliases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          alias_normalized TEXT NOT NULL UNIQUE,
          subject_id INTEGER NOT NULL,
          created_at TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE TimetableSlots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          class_id TEXT NOT NULL DEFAULT '',
          day_of_week TEXT NOT NULL,
          period_num INTEGER NOT NULL DEFAULT 0,
          end_period_num INTEGER,
          start_minute INTEGER,
          end_minute INTEGER,
          subject_id INTEGER NOT NULL,
          effective_from TEXT,
          effective_to TEXT,
          attendance_units INTEGER NOT NULL DEFAULT 1,
          needs_resolution INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT ''
        );
        INSERT INTO TimetableSlots (id, class_id, day_of_week, period_num, start_minute, end_minute, subject_id, needs_resolution)
        VALUES (1, 'cls_net_v6', 'Monday', 99, NULL, NULL, 1, 0);
        INSERT INTO TimetableSlots (id, class_id, day_of_week, period_num, start_minute, end_minute, subject_id, needs_resolution)
        VALUES (2, 'cls_os_v6', 'Tuesday', 1, NULL, NULL, 2, 0);
        CREATE TABLE DailyExceptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          date TEXT NOT NULL,
          period_num INTEGER NOT NULL DEFAULT 0,
          class_id TEXT,
          subject_id INTEGER NOT NULL,
          start_minute INTEGER,
          end_minute INTEGER,
          units INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL
        );
        INSERT INTO DailyExceptions (id, date, period_num, class_id, subject_id, units, status)
        VALUES (1, '2026-12-14', 99, 'cls_net_v6', 1, 1, 'absent');
        CREATE TABLE ExamPeriods (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          start_date TEXT NOT NULL,
          end_date TEXT NOT NULL
        );
        CREATE TABLE ManualAdjustments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          subject_id INTEGER NOT NULL,
          date TEXT NOT NULL,
          held_delta INTEGER NOT NULL DEFAULT 0,
          attended_delta INTEGER NOT NULL DEFAULT 0,
          action_type TEXT NOT NULL,
          note TEXT
        );
      `);

      await migrateDatabase(v6Db);
      await migrateDatabase(v6Db); // Idempotent re-run
      expect((await v6Db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;'))?.user_version).toBe(7);

      const slots = await getAllSlots(v6Db);
      const netSlot = slots.find((s) => s.id === 1)!;
      const osSlot = slots.find((s) => s.id === 2)!;
      expect(netSlot.needs_resolution).toBe(1);
      expect(netSlot.start_minute).toBeNull();
      expect(osSlot.needs_resolution).toBe(0);
      expect(osSlot.start_minute).toBe(540);
      expect(osSlot.end_minute).toBe(600);

      // Attendance history remains intact
      const stats = await calculatePerSubject(v6Db);
      expect(stats.find((s) => s.subjectId === 1)).toMatchObject({ held: 1, attended: 0 });
      expect(stats.find((s) => s.subjectId === 2)).toMatchObject({ held: 1, attended: 1 });
    } finally {
      v6Db.close();
    }
  });
});

describe('Additional edge-case regressions (conflict intersection, V7 per-revision timings, fingerprint subject identity)', () => {
  it('Bug 1: conflict resolution replacement does not delete or prompt for OS attendance outside Networks revision range', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      const netId = await addSubject(db, 'Networks', 'theory');
      const osId = await addSubject(db, 'OS', 'theory');

      const netSlotId = await addSlot(db, 'Monday', 0, netId, {
        effectiveFrom: '2027-01-18',
        effectiveTo: '2027-01-24',
        startMinute: 9 * 60,
        endMinute: 10 * 60,
      });
      const osSlotId = await addSlot(db, 'Monday', 0, osId, {
        effectiveFrom: null,
        effectiveTo: null,
        startMinute: 11 * 60,
        endMinute: 12 * 60,
      });
      const osSlot = (await getAllSlots(db)).find((s) => s.id === osSlotId)!;

      // OS has an absence on Jan 18 (inside Networks range) AND Jan 25 (outside Networks range)
      await setException(db, '2027-01-18', 0, osId, 'absent', { classId: osSlot.class_id });
      await setException(db, '2027-01-25', 0, osId, 'absent', { classId: osSlot.class_id });

      const wholeScope = { type: 'whole_semester' as const, effectiveFrom: null, effectiveTo: null };
      // First call without reconcileMode must prompt ONLY for Jan 18, not Jan 25
      let caught: ReconciliationRequiredError | null = null;
      try {
        await resolveScheduleConflictAtomic(db, {
          action: 'replace_existing',
          candidate: {
            editingSlotId: netSlotId,
            dayOfWeek: 'Monday',
            subjectId: netId,
            startMinute: 11 * 60,
            endMinute: 12 * 60,
            units: 1,
            scope: wholeScope,
          },
          conflictingSlotId: osSlotId,
          requireReconciliation: true,
        });
      } catch (err) {
        if (err instanceof ReconciliationRequiredError) caught = err;
      }
      expect(caught).not.toBeNull();
      expect(caught!.affectedMarks.map((m) => m.date)).toEqual(['2027-01-18']);

      // Discarding affected marks deletes ONLY Jan 18 and leaves Jan 25 absence + OS revision intact
      await resolveScheduleConflictAtomic(db, {
        action: 'replace_existing',
        candidate: {
          editingSlotId: netSlotId,
          dayOfWeek: 'Monday',
          subjectId: netId,
          startMinute: 11 * 60,
          endMinute: 12 * 60,
          units: 1,
          scope: wholeScope,
        },
        conflictingSlotId: osSlotId,
        requireReconciliation: true,
        reconcileMode: 'discard_marks',
      });

      const jan18Ex = await getExceptionsBetween(db, '2027-01-18', '2027-01-18');
      const jan25Ex = await getExceptionsBetween(db, '2027-01-25', '2027-01-25');
      expect(jan18Ex).toHaveLength(0);
      expect(jan25Ex).toHaveLength(1);
      expect(jan25Ex[0].status).toBe('absent');

      const jan25Report = computeAttendanceReport({
        semesterStart: '2027-01-25',
        semesterEnd: '2027-01-25',
        todayStr: '2027-01-25',
        subjects: await getAllSubjects(db),
        slots: await getAllSlots(db),
        exceptions: await getExceptionsBetween(db, '2027-01-01', '2027-02-01'),
        examPeriods: [],
        manualAdjustments: [],
      });
      expect(jan25Report.subjectResults.find((s) => s.subjectId === osId)).toMatchObject({
        held: 1,
        attended: 0,
      });
    } finally {
      db.close();
    }
  });

  it('Bug 2: V7 migration assigns per-revision timings to exceptions sharing the same class_id', async () => {
    const v6Db = createInMemorySqliteDb();
    try {
      await v6Db.execAsync(`
        PRAGMA user_version = 6;
        CREATE TABLE UserPreferences (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          calculation_mode TEXT NOT NULL DEFAULT 'aggregate',
          semester_start TEXT NOT NULL DEFAULT '2027-01-18',
          semester_end TEXT NOT NULL DEFAULT '2027-02-01',
          exam_start TEXT,
          exam_end TEXT,
          onboarding_complete INTEGER NOT NULL DEFAULT 1
        );
        INSERT INTO UserPreferences (id) VALUES (1);
        CREATE TABLE Subjects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'theory',
          manual_held_offset INTEGER NOT NULL DEFAULT 0,
          manual_attended_offset INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO Subjects (id, name, type) VALUES (1, 'Networks', 'theory');
        CREATE TABLE PeriodTimings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          day_of_week TEXT,
          period_num INTEGER NOT NULL,
          start_time TEXT NOT NULL,
          end_time TEXT NOT NULL,
          start_minute INTEGER,
          end_minute INTEGER
        );
        INSERT INTO PeriodTimings (id, day_of_week, period_num, start_time, end_time, start_minute, end_minute)
        VALUES (1, NULL, 1, '09:00', '10:00', 540, 600),
               (2, NULL, 2, '11:00', '12:00', 660, 720);
        CREATE TABLE SubjectAliases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          alias_normalized TEXT NOT NULL UNIQUE,
          subject_id INTEGER NOT NULL,
          created_at TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE TimetableSlots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          class_id TEXT NOT NULL DEFAULT '',
          day_of_week TEXT NOT NULL,
          period_num INTEGER NOT NULL DEFAULT 0,
          end_period_num INTEGER,
          start_minute INTEGER,
          end_minute INTEGER,
          subject_id INTEGER NOT NULL,
          effective_from TEXT,
          effective_to TEXT,
          attendance_units INTEGER NOT NULL DEFAULT 1,
          needs_resolution INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT ''
        );
        INSERT INTO TimetableSlots (id, class_id, day_of_week, period_num, start_minute, end_minute, subject_id, effective_from, effective_to)
        VALUES (1, 'cls_net', 'Monday', 1, NULL, NULL, 1, NULL, '2027-01-24'),
               (2, 'cls_net', 'Monday', 2, NULL, NULL, 1, '2027-01-25', NULL);
        CREATE TABLE DailyExceptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          date TEXT NOT NULL,
          period_num INTEGER NOT NULL DEFAULT 0,
          class_id TEXT,
          subject_id INTEGER NOT NULL,
          start_minute INTEGER,
          end_minute INTEGER,
          units INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL
        );
        INSERT INTO DailyExceptions (id, date, period_num, class_id, subject_id, start_minute, end_minute, units, status)
        VALUES (1, '2027-01-18', 1, 'cls_net', 1, NULL, NULL, 1, 'absent'),
               (2, '2027-01-25', 2, 'cls_net', 1, NULL, NULL, 1, 'absent');
        CREATE TABLE ExamPeriods (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          start_date TEXT NOT NULL,
          end_date TEXT NOT NULL
        );
        CREATE TABLE ManualAdjustments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          subject_id INTEGER NOT NULL,
          date TEXT NOT NULL,
          held_delta INTEGER NOT NULL DEFAULT 0,
          attended_delta INTEGER NOT NULL DEFAULT 0,
          action_type TEXT NOT NULL,
          note TEXT
        );
      `);

      await migrateDatabase(v6Db);
      const exRows = await getExceptionsBetween(v6Db, '2027-01-01', '2027-02-01');
      expect(exRows.find((e) => e.date === '2027-01-18')).toMatchObject({
        start_minute: 9 * 60,
        end_minute: 10 * 60,
      });
      expect(exRows.find((e) => e.date === '2027-01-25')).toMatchObject({
        start_minute: 11 * 60,
        end_minute: 12 * 60,
      });
    } finally {
      v6Db.close();
    }
  });

  it('Bug 3: import fingerprint detects in-place subject/class replacement on same retired slot row ID', async () => {
    const db = createInMemorySqliteDb();
    try {
      await migrateDatabase(db);
      const netId = await addSubject(db, 'Networks', 'theory');
      const osId = await addSubject(db, 'OS', 'theory');
      const netSlotId = await addSlot(db, 'Monday', 0, netId, {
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
            { day: 'Tuesday', subject_raw: 'OS', is_lab: false, start_time: '10:00', end_time: '11:00' },
          ],
        })
      );
      const draftParams = {
        data: parsed.data!,
        mode: 'replace' as const,
        scope: { type: 'whole_semester' as const, effectiveFrom: null, effectiveTo: null },
        supersedeFuture: false,
        confirmedFreeDays: ['Monday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as ('Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday')[],
      };

      const approvedPlan = planTimetableImport({
        ...draftParams,
        existingSubjects: await getAllSubjects(db),
        existingAliases: [],
        existingSlots: await getAllSlots(db),
        periodTimings: [],
        exceptions: await getExceptionsBetween(db, '1900-01-01', '2999-12-31'),
      });
      expect(approvedPlan.meetingsToRetire.map((r) => r.id)).toEqual([netSlotId]);

      // Mutate the exact same slot row ID to belong to OS instead of Networks
      await db.runAsync(
        'UPDATE TimetableSlots SET subject_id = ?, class_id = ? WHERE id = ?;',
        [osId, 'cls_replaced_os', netSlotId]
      );

      await expect(
        revalidateAndApplyTimetableImport(db, draftParams, approvedPlan)
      ).rejects.toBeInstanceOf(PlanStaleError);

      // OS row ID 1 must NOT be retired
      const remaining = await getAllSlots(db);
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ id: netSlotId, subject_id: osId });
    } finally {
      db.close();
    }
  });
});
