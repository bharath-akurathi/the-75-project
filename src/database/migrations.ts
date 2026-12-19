/**
 * The 75 Project — Database Migrations
 * Incremental transactional migrations through Schema v7.
 */

import type { SQLiteDatabase } from 'expo-sqlite';
import { CREATE_TABLES_SQL, SEED_PREFERENCES_SQL } from './schema';
import {
  generateClassId,
  parseClockTimeToMinutes,
  parseLocalIsoDate,
  validateTimeInterval,
} from '../utils/timeHelpers';

const JS_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const REQUIRED_USER_PREF_COLUMNS = [
  'calculation_mode',
  'semester_start',
  'semester_end',
  'exam_start',
  'exam_end',
  'onboarding_complete',
];

const REQUIRED_SUBJECT_COLUMNS = [
  'name',
  'type',
  'manual_held_offset',
  'manual_attended_offset',
];

const REQUIRED_TIMETABLE_SLOT_COLUMNS_V5 = [
  'day_of_week',
  'period_num',
  'end_period_num',
  'subject_id',
  'effective_from',
  'effective_to',
  'needs_resolution',
];

const REQUIRED_TIMETABLE_SLOT_COLUMNS_V6 = [
  ...REQUIRED_TIMETABLE_SLOT_COLUMNS_V5,
  'class_id',
  'start_minute',
  'end_minute',
  'attendance_units',
  'created_at',
  'updated_at',
];

const REQUIRED_DAILY_EXCEPTION_COLUMNS_V6 = [
  'date',
  'period_num',
  'class_id',
  'subject_id',
  'start_minute',
  'end_minute',
  'units',
  'status',
];

async function reconcileActiveSlotsBeforeIndexing(db: SQLiteDatabase): Promise<void> {
  const activeRows = await db.getAllAsync<{
    id: number;
    day_of_week: string;
    period_num: number;
    end_period_num: number | null;
    subject_id: number;
  }>(
    `SELECT id, day_of_week, period_num, end_period_num, subject_id
     FROM TimetableSlots
     WHERE effective_to IS NULL
     ORDER BY id ASC;`
  );

  const seenExact = new Set<string>();
  const duplicateIds: number[] = [];
  const uniqueRows: typeof activeRows = [];

  for (const row of activeRows) {
    const endPeriod = row.end_period_num ?? row.period_num;
    const key = `${row.day_of_week}|${row.period_num}|${endPeriod}|${row.subject_id}`;
    if (seenExact.has(key)) {
      duplicateIds.push(row.id);
    } else {
      seenExact.add(key);
      uniqueRows.push(row);
    }
  }

  for (const dupId of duplicateIds) {
    await db.runAsync('DELETE FROM TimetableSlots WHERE id = ?;', [dupId]);
  }

  const conflictIds = new Set<number>();
  for (let i = 0; i < uniqueRows.length; i++) {
    for (let j = i + 1; j < uniqueRows.length; j++) {
      const a = uniqueRows[i];
      const b = uniqueRows[j];
      if (a.day_of_week !== b.day_of_week) continue;
      const aEnd = a.end_period_num ?? a.period_num;
      const bEnd = b.end_period_num ?? b.period_num;
      if (a.period_num <= bEnd && b.period_num <= aEnd) {
        conflictIds.add(a.id);
        conflictIds.add(b.id);
      }
    }
  }

  for (const conflictId of conflictIds) {
    await db.runAsync('UPDATE TimetableSlots SET needs_resolution = 1 WHERE id = ?;', [conflictId]);
  }
}

async function getTableColumns(db: SQLiteDatabase, tableName: string): Promise<Set<string>> {
  const rows = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${tableName});`);
  return new Set(rows.map((r) => r.name));
}

async function ensureColumn(
  db: SQLiteDatabase,
  tableName: string,
  columnName: string,
  definitionSql: string
): Promise<void> {
  const cols = await getTableColumns(db, tableName);
  if (!cols.has(columnName)) {
    await db.execAsync(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definitionSql};`);
  }
}

async function assertRequiredColumns(
  db: SQLiteDatabase,
  tableName: string,
  requiredColumns: string[]
): Promise<void> {
  const cols = await getTableColumns(db, tableName);
  const missing = requiredColumns.filter((c) => !cols.has(c));
  if (missing.length > 0) {
    throw new Error(`Migration verification failed for ${tableName}: missing columns ${missing.join(', ')}`);
  }
}

export async function migrateDatabase(db: SQLiteDatabase): Promise<void> {
  await db.execAsync('PRAGMA journal_mode = WAL;');
  await db.execAsync('PRAGMA foreign_keys = ON;');

  // Create missing base tables without premature indexes so V0-V5 upgrades can clean/rebuild first
  const baseTablesSql = CREATE_TABLES_SQL
    .replace(/CREATE UNIQUE INDEX IF NOT EXISTS[\s\S]*?;/g, '')
    .replace(/CREATE INDEX IF NOT EXISTS[\s\S]*?;/g, '');
  await db.execAsync(baseTablesSql);

  const result = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;');
  const currentVersion = result?.user_version ?? 0;

  if (currentVersion === 0) {
    await db.withTransactionAsync(async () => {
      await ensureColumn(db, 'UserPreferences', 'semester_end', 'TEXT NOT NULL DEFAULT ""');
      await ensureColumn(db, 'UserPreferences', 'exam_start', 'TEXT');
      await ensureColumn(db, 'UserPreferences', 'exam_end', 'TEXT');
      await ensureColumn(db, 'Subjects', 'manual_held_offset', 'INTEGER NOT NULL DEFAULT 0');
      await ensureColumn(db, 'Subjects', 'manual_attended_offset', 'INTEGER NOT NULL DEFAULT 0');

      await assertRequiredColumns(db, 'UserPreferences', REQUIRED_USER_PREF_COLUMNS);
      await assertRequiredColumns(db, 'Subjects', REQUIRED_SUBJECT_COLUMNS);
      await db.execAsync('PRAGMA user_version = 1;');
    });
  }

  if (currentVersion <= 1) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS ExamPeriods (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          start_date TEXT NOT NULL,
          end_date TEXT NOT NULL
        );
      `);

      await assertRequiredColumns(db, 'UserPreferences', ['exam_start', 'exam_end']);
      const prefs = await db.getFirstAsync<{ exam_start: string | null; exam_end: string | null }>(
        'SELECT exam_start, exam_end FROM UserPreferences WHERE id = 1;'
      );
      if (prefs?.exam_start && prefs?.exam_end) {
        const existingExam = await db.getFirstAsync<{ id: number }>(
          'SELECT id FROM ExamPeriods WHERE start_date = ? AND end_date = ? LIMIT 1;',
          [prefs.exam_start, prefs.exam_end]
        );
        if (!existingExam) {
          await db.runAsync(
            'INSERT INTO ExamPeriods (name, start_date, end_date) VALUES (?, ?, ?);',
            ['Migrated Exam', prefs.exam_start, prefs.exam_end]
          );
        }
      }

      await assertRequiredColumns(db, 'ExamPeriods', ['name', 'start_date', 'end_date']);
      await db.execAsync('PRAGMA user_version = 2;');
    });
  }

  if (currentVersion <= 2) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS ManualAdjustments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          subject_id INTEGER NOT NULL,
          date TEXT NOT NULL,
          held_delta INTEGER NOT NULL,
          attended_delta INTEGER NOT NULL,
          action_type TEXT NOT NULL,
          note TEXT,
          FOREIGN KEY (subject_id) REFERENCES Subjects(id) ON DELETE CASCADE
        );
      `);

      await assertRequiredColumns(db, 'ManualAdjustments', [
        'subject_id',
        'date',
        'held_delta',
        'attended_delta',
        'action_type',
        'note',
      ]);
      await db.execAsync('PRAGMA user_version = 3;');
    });
  }

  if (currentVersion <= 3) {
    await db.withTransactionAsync(async () => {
      await ensureColumn(db, 'UserPreferences', 'semester_end', 'TEXT NOT NULL DEFAULT ""');
      await ensureColumn(db, 'UserPreferences', 'exam_start', 'TEXT');
      await ensureColumn(db, 'UserPreferences', 'exam_end', 'TEXT');
      await ensureColumn(db, 'Subjects', 'manual_held_offset', 'INTEGER NOT NULL DEFAULT 0');
      await ensureColumn(db, 'Subjects', 'manual_attended_offset', 'INTEGER NOT NULL DEFAULT 0');
      await ensureColumn(db, 'TimetableSlots', 'end_period_num', 'INTEGER');
      await ensureColumn(db, 'TimetableSlots', 'effective_from', 'TEXT');
      await ensureColumn(db, 'TimetableSlots', 'effective_to', 'TEXT');
      await ensureColumn(db, 'TimetableSlots', 'needs_resolution', 'INTEGER NOT NULL DEFAULT 0');

      await db.runAsync(`
        UPDATE Subjects
        SET manual_held_offset = manual_held_offset - COALESCE((
              SELECT SUM(held_delta) FROM ManualAdjustments WHERE ManualAdjustments.subject_id = Subjects.id
            ), 0),
            manual_attended_offset = manual_attended_offset - COALESCE((
              SELECT SUM(attended_delta) FROM ManualAdjustments WHERE ManualAdjustments.subject_id = Subjects.id
            ), 0)
        WHERE EXISTS (
          SELECT 1 FROM ManualAdjustments WHERE ManualAdjustments.subject_id = Subjects.id
        );
      `);

      await reconcileActiveSlotsBeforeIndexing(db);

      await assertRequiredColumns(db, 'UserPreferences', REQUIRED_USER_PREF_COLUMNS);
      await assertRequiredColumns(db, 'Subjects', REQUIRED_SUBJECT_COLUMNS);
      await assertRequiredColumns(db, 'TimetableSlots', REQUIRED_TIMETABLE_SLOT_COLUMNS_V5);
      await db.execAsync('PRAGMA user_version = 4;');
    });
  }

  if (currentVersion <= 4) {
    await db.withTransactionAsync(async () => {
      await ensureColumn(db, 'TimetableSlots', 'needs_resolution', 'INTEGER NOT NULL DEFAULT 0');
      await reconcileActiveSlotsBeforeIndexing(db);
      await assertRequiredColumns(db, 'TimetableSlots', REQUIRED_TIMETABLE_SLOT_COLUMNS_V5);
      await db.execAsync('PRAGMA user_version = 5;');
    });
  }

  if (currentVersion <= 5) {
    // V5 -> V6: Time-interval schedule revisions, stable class_id meetings, unit attendance, and exception mapping
    await db.withTransactionAsync(async () => {
      const nowIso = new Date().toISOString();

      // 1. Rebuild PeriodTimings to drop legacy single-column UNIQUE(period_num) and support weekday scopes
      await ensureColumn(db, 'PeriodTimings', 'day_of_week', 'TEXT');
      await ensureColumn(db, 'PeriodTimings', 'start_minute', 'INTEGER');
      await ensureColumn(db, 'PeriodTimings', 'end_minute', 'INTEGER');

      const timingCols = await getTableColumns(db, 'PeriodTimings');
      const existingTimings = await db.getAllAsync<{
        row_id: number;
        day_of_week: string | null;
        period_num: number;
        start_time: string;
        end_time: string;
        start_minute: number | null;
        end_minute: number | null;
      }>(
        `SELECT ${timingCols.has('id') ? 'id' : 'rowid'} AS row_id, day_of_week, period_num, start_time, end_time, start_minute, end_minute FROM PeriodTimings ORDER BY row_id ASC;`
      );

      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS PeriodTimings_v6 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          day_of_week TEXT CHECK(day_of_week IS NULL OR day_of_week IN ('Monday','Tuesday','Wednesday','Thursday','Friday','Saturday')),
          period_num INTEGER NOT NULL,
          start_time TEXT NOT NULL,
          end_time TEXT NOT NULL,
          start_minute INTEGER,
          end_minute INTEGER
        );
      `);

      const defaultTimingMap = new Map<number, { startMin: number; endMin: number }>();
      for (const t of existingTimings) {
        const startMin = t.start_minute ?? parseClockTimeToMinutes(t.start_time, false);
        const endMin = t.end_minute ?? parseClockTimeToMinutes(t.end_time, true);
        await db.runAsync(
          `INSERT INTO PeriodTimings_v6 (id, day_of_week, period_num, start_time, end_time, start_minute, end_minute)
           VALUES (?, ?, ?, ?, ?, ?, ?);`,
          [t.row_id, t.day_of_week ?? null, t.period_num, t.start_time, t.end_time, startMin, endMin]
        );
        if (!t.day_of_week && startMin !== null && endMin !== null && validateTimeInterval(startMin, endMin).valid) {
          defaultTimingMap.set(t.period_num, { startMin, endMin });
        }
      }

      await db.execAsync('DROP TABLE PeriodTimings;');
      await db.execAsync('ALTER TABLE PeriodTimings_v6 RENAME TO PeriodTimings;');
      await db.execAsync(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_period_timings_scope
        ON PeriodTimings(COALESCE(day_of_week, ''), period_num);
      `);

      // 2. Ensure SubjectAliases table
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS SubjectAliases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          alias_normalized TEXT NOT NULL UNIQUE,
          subject_id INTEGER NOT NULL,
          created_at TEXT NOT NULL DEFAULT '',
          FOREIGN KEY (subject_id) REFERENCES Subjects(id) ON DELETE CASCADE
        );
      `);

      // 3. Upgrade TimetableSlots with class_id, start_minute, end_minute, attendance_units, timestamps
      await ensureColumn(db, 'TimetableSlots', 'class_id', "TEXT NOT NULL DEFAULT ''");
      await ensureColumn(db, 'TimetableSlots', 'start_minute', 'INTEGER');
      await ensureColumn(db, 'TimetableSlots', 'end_minute', 'INTEGER');
      await ensureColumn(db, 'TimetableSlots', 'attendance_units', 'INTEGER NOT NULL DEFAULT 1');
      await ensureColumn(db, 'TimetableSlots', 'needs_resolution', 'INTEGER NOT NULL DEFAULT 0');
      await ensureColumn(db, 'TimetableSlots', 'created_at', "TEXT NOT NULL DEFAULT ''");
      await ensureColumn(db, 'TimetableSlots', 'updated_at', "TEXT NOT NULL DEFAULT ''");

      const legacySlots = await db.getAllAsync<{
        id: number;
        class_id: string;
        day_of_week: string;
        period_num: number;
        end_period_num: number | null;
        start_minute: number | null;
        end_minute: number | null;
        subject_id: number;
        effective_from: string | null;
        effective_to: string | null;
        attendance_units: number;
        needs_resolution: number;
        created_at: string;
        updated_at: string;
      }>('SELECT * FROM TimetableSlots ORDER BY id ASC;');

      // Group disjoint historical revisions that share exact legacy meeting key into one stable class_id
      const classIdByLegacyKey = new Map<string, string>();
      const migratedSlots: typeof legacySlots = [];

      for (const sl of legacySlots) {
        const endP = sl.end_period_num && sl.end_period_num > sl.period_num ? sl.end_period_num : sl.period_num;
        let classId = sl.class_id?.trim() || '';
        if (!classId) {
          const legacyKey = `${sl.day_of_week}|${sl.period_num}|${endP}|${sl.subject_id}`;
          const candidateExisting = classIdByLegacyKey.get(legacyKey);
          if (candidateExisting) {
            const overlapsSameKey = migratedSlots.some(
              (m) =>
                m.class_id === candidateExisting &&
                !(
                  (m.effective_to && sl.effective_from && m.effective_to < sl.effective_from) ||
                  (sl.effective_to && m.effective_from && sl.effective_to < m.effective_from)
                )
            );
            classId = overlapsSameKey ? generateClassId() : candidateExisting;
          } else {
            classId = generateClassId();
            classIdByLegacyKey.set(legacyKey, classId);
          }
        }

        const startMin =
          sl.start_minute !== null && sl.start_minute !== undefined
            ? sl.start_minute
            : (defaultTimingMap.get(sl.period_num)?.startMin ?? null);
        const endMin =
          sl.end_minute !== null && sl.end_minute !== undefined
            ? sl.end_minute
            : (defaultTimingMap.get(endP)?.endMin ?? null);

        const hasValidInterval =
          startMin !== null &&
          endMin !== null &&
          validateTimeInterval(startMin, endMin).valid;

        const needsResolution = !hasValidInterval ? 1 : (sl.needs_resolution ?? 0);
        const units = sl.attendance_units > 0 ? sl.attendance_units : 1;
        const createdAt = sl.created_at || nowIso;
        const updatedAt = sl.updated_at || nowIso;

        await db.runAsync(
          `UPDATE TimetableSlots
           SET class_id = ?, start_minute = ?, end_minute = ?, attendance_units = ?,
               needs_resolution = ?, created_at = ?, updated_at = ?
           WHERE id = ?;`,
          [classId, startMin, endMin, units, needsResolution, createdAt, updatedAt, sl.id]
        );

        migratedSlots.push({
          ...sl,
          class_id: classId,
          start_minute: startMin,
          end_minute: endMin,
          attendance_units: units,
          needs_resolution: needsResolution,
          created_at: createdAt,
          updated_at: updatedAt,
        });
      }

      // Drop legacy period_num uniqueness constraint and create V6 range indexes
      await db.execAsync('DROP INDEX IF EXISTS idx_unique_active_slot;');
      await db.execAsync(`
        CREATE INDEX IF NOT EXISTS idx_slots_day_range
        ON TimetableSlots(day_of_week, effective_from, effective_to);
      `);
      await db.execAsync(`
        CREATE INDEX IF NOT EXISTS idx_slots_class_range
        ON TimetableSlots(class_id, effective_from, effective_to);
      `);

      // 4. Rebuild DailyExceptions to attach stable class_id, start_minute, end_minute, units
      const beforeExceptionCountRow = await db.getFirstAsync<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM DailyExceptions;'
      );
      const beforeExceptionCount = beforeExceptionCountRow?.cnt ?? 0;

      await ensureColumn(db, 'DailyExceptions', 'class_id', 'TEXT');
      await ensureColumn(db, 'DailyExceptions', 'start_minute', 'INTEGER');
      await ensureColumn(db, 'DailyExceptions', 'end_minute', 'INTEGER');
      await ensureColumn(db, 'DailyExceptions', 'units', 'INTEGER NOT NULL DEFAULT 1');

      const existingExceptions = await db.getAllAsync<{
        id: number;
        date: string;
        period_num: number;
        class_id: string | null;
        subject_id: number;
        start_minute: number | null;
        end_minute: number | null;
        units: number | null;
        status: string;
      }>('SELECT id, date, period_num, class_id, subject_id, start_minute, end_minute, units, status FROM DailyExceptions ORDER BY id ASC;');

      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS DailyExceptions_v6 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          date TEXT NOT NULL,
          period_num INTEGER NOT NULL DEFAULT 0,
          class_id TEXT,
          subject_id INTEGER NOT NULL,
          start_minute INTEGER,
          end_minute INTEGER,
          units INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL CHECK(status IN ('absent', 'cancelled')),
          FOREIGN KEY (subject_id) REFERENCES Subjects(id) ON DELETE CASCADE
        );
      `);

      for (const ex of existingExceptions) {
        let mappedClassId = ex.class_id ?? null;
        let mappedStart = ex.start_minute ?? null;
        let mappedEnd = ex.end_minute ?? null;

        if (!mappedClassId) {
          const exWeekday = JS_DAYS[parseLocalIsoDate(ex.date).getDay()];
          const matchingSlot = migratedSlots
            .filter(
              (sl) =>
                sl.day_of_week === exWeekday &&
                sl.subject_id === ex.subject_id &&
                sl.period_num === ex.period_num &&
                (!sl.effective_from || ex.date >= sl.effective_from) &&
                (!sl.effective_to || ex.date <= sl.effective_to)
            )
            .sort((a, b) => a.needs_resolution - b.needs_resolution || a.id - b.id)[0];

          if (matchingSlot) {
            mappedClassId = matchingSlot.class_id;
            mappedStart = matchingSlot.start_minute;
            mappedEnd = matchingSlot.end_minute;
          }
        }

        await db.runAsync(
          `INSERT INTO DailyExceptions_v6 (id, date, period_num, class_id, subject_id, start_minute, end_minute, units, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
          [
            ex.id,
            ex.date,
            ex.period_num,
            mappedClassId,
            ex.subject_id,
            mappedStart,
            mappedEnd,
            ex.units && ex.units > 0 ? ex.units : 1,
            ex.status,
          ]
        );
      }

      await db.execAsync('DROP TABLE DailyExceptions;');
      await db.execAsync('ALTER TABLE DailyExceptions_v6 RENAME TO DailyExceptions;');
      await db.execAsync(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_exception_class
        ON DailyExceptions(date, class_id)
        WHERE class_id IS NOT NULL;
      `);
      await db.execAsync(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_exception_legacy
        ON DailyExceptions(date, period_num, subject_id)
        WHERE class_id IS NULL;
      `);

      // 5. Verification before advancing user_version
      const afterExceptionCountRow = await db.getFirstAsync<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM DailyExceptions;'
      );
      if ((afterExceptionCountRow?.cnt ?? 0) !== beforeExceptionCount) {
        throw new Error('Migration verification failed: DailyExceptions row count mismatch.');
      }

      const fkViolations = await db.getAllAsync<Record<string, unknown>>('PRAGMA foreign_key_check;');
      if (fkViolations.length > 0) {
        throw new Error(`Migration verification failed: ${fkViolations.length} foreign key violation(s).`);
      }

      await assertRequiredColumns(db, 'UserPreferences', REQUIRED_USER_PREF_COLUMNS);
      await assertRequiredColumns(db, 'Subjects', REQUIRED_SUBJECT_COLUMNS);
      await assertRequiredColumns(db, 'TimetableSlots', REQUIRED_TIMETABLE_SLOT_COLUMNS_V6);
      await assertRequiredColumns(db, 'DailyExceptions', REQUIRED_DAILY_EXCEPTION_COLUMNS_V6);
      await db.execAsync('PRAGMA user_version = 6;');
    });
  }

  if (currentVersion < 7) {
    await db.withTransactionAsync(async () => {
      const nowIso = new Date().toISOString();
      const timings = await db.getAllAsync<{
        day_of_week: string | null;
        period_num: number;
        start_time: string;
        end_time: string;
        start_minute: number | null;
        end_minute: number | null;
      }>('SELECT day_of_week, period_num, start_time, end_time, start_minute, end_minute FROM PeriodTimings;');

      const scopedTimingMap = new Map<string, { startMin: number; endMin: number }>();
      for (const t of timings) {
        const sMin = t.start_minute ?? parseClockTimeToMinutes(t.start_time, false);
        const eMin = t.end_minute ?? parseClockTimeToMinutes(t.end_time, true);
        if (sMin !== null && eMin !== null && validateTimeInterval(sMin, eMin).valid) {
          scopedTimingMap.set(`${t.day_of_week ?? ''}::${t.period_num}`, { startMin: sMin, endMin: eMin });
        }
      }

      const slots = await db.getAllAsync<{
        id: number;
        class_id: string;
        subject_id: number;
        day_of_week: string;
        period_num: number;
        end_period_num: number | null;
        start_minute: number | null;
        end_minute: number | null;
        effective_from: string | null;
        effective_to: string | null;
        needs_resolution: number;
      }>(
        `SELECT id, class_id, subject_id, day_of_week, period_num, end_period_num,
                start_minute, end_minute, effective_from, effective_to, needs_resolution
         FROM TimetableSlots ORDER BY id ASC;`
      );

      const pendingExceptions = await db.getAllAsync<{
        id: number;
        date: string;
        class_id: string | null;
        subject_id: number;
        start_minute: number | null;
        end_minute: number | null;
      }>(
        `SELECT id, date, class_id, subject_id, start_minute, end_minute
         FROM DailyExceptions
         WHERE class_id IS NOT NULL AND (start_minute IS NULL OR end_minute IS NULL);`
      );

      for (const sl of slots) {
        let startMin = sl.start_minute;
        let endMin = sl.end_minute;
        const endP =
          sl.end_period_num != null && sl.end_period_num > sl.period_num
            ? sl.end_period_num
            : sl.period_num;

        if ((startMin === null || startMin === undefined) && sl.period_num > 0) {
          startMin =
            scopedTimingMap.get(`${sl.day_of_week}::${sl.period_num}`)?.startMin ??
            scopedTimingMap.get(`::${sl.period_num}`)?.startMin ??
            null;
        }
        if ((endMin === null || endMin === undefined) && endP > 0) {
          endMin =
            scopedTimingMap.get(`${sl.day_of_week}::${endP}`)?.endMin ??
            scopedTimingMap.get(`::${endP}`)?.endMin ??
            null;
        }

        const hasValidInterval =
          startMin !== null &&
          startMin !== undefined &&
          endMin !== null &&
          endMin !== undefined &&
          validateTimeInterval(startMin, endMin).valid;

        const nextNeedsResolution = !hasValidInterval ? 1 : (sl.needs_resolution ?? 0);
        if (
          startMin !== sl.start_minute ||
          endMin !== sl.end_minute ||
          nextNeedsResolution !== (sl.needs_resolution ?? 0)
        ) {
          await db.runAsync(
            `UPDATE TimetableSlots
             SET start_minute = ?, end_minute = ?, needs_resolution = ?, updated_at = ?
             WHERE id = ?;`,
            [startMin ?? null, endMin ?? null, nextNeedsResolution, nowIso, sl.id]
          );
        }

        if (sl.class_id && hasValidInterval) {
          for (const ex of pendingExceptions) {
            if (ex.class_id !== sl.class_id || ex.subject_id !== sl.subject_id) continue;
            if (sl.effective_from && ex.date < sl.effective_from) continue;
            if (sl.effective_to && ex.date > sl.effective_to) continue;
            const parsedExDate = parseLocalIsoDate(ex.date);
            if (isNaN(parsedExDate.getTime())) continue;
            if (JS_DAYS[parsedExDate.getDay()] !== sl.day_of_week) continue;

            await db.runAsync(
              `UPDATE DailyExceptions
               SET start_minute = COALESCE(start_minute, ?),
                   end_minute = COALESCE(end_minute, ?)
               WHERE id = ?;`,
              [startMin!, endMin!, ex.id]
            );
            ex.start_minute = ex.start_minute ?? startMin!;
            ex.end_minute = ex.end_minute ?? endMin!;
          }
        }
      }

      await assertRequiredColumns(db, 'TimetableSlots', REQUIRED_TIMETABLE_SLOT_COLUMNS_V6);
      await assertRequiredColumns(db, 'DailyExceptions', REQUIRED_DAILY_EXCEPTION_COLUMNS_V6);
      await db.execAsync('PRAGMA user_version = 7;');
    });
  }

  await db.execAsync(SEED_PREFERENCES_SQL);
}
