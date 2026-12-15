/**
 * The 75 Project — Database Migrations
 * Called from SQLiteProvider onInit
 */

import type { SQLiteDatabase } from 'expo-sqlite';
import { CREATE_TABLES_SQL, SEED_PREFERENCES_SQL } from './schema';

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

const REQUIRED_TIMETABLE_SLOT_COLUMNS = [
  'day_of_week',
  'period_num',
  'end_period_num',
  'subject_id',
  'effective_from',
  'effective_to',
  'needs_resolution',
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
  // Enable WAL mode for better performance
  await db.execAsync('PRAGMA journal_mode = WAL;');

  // Enable foreign keys
  await db.execAsync('PRAGMA foreign_keys = ON;');

  // Create missing base tables (avoid creating new unique indexes until V4 deduplication runs)
  const baseTablesSql = CREATE_TABLES_SQL.replace(
    /CREATE UNIQUE INDEX IF NOT EXISTS[\s\S]*?;/g,
    ''
  );
  await db.execAsync(baseTablesSql);

  const result = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;');
  const currentVersion = result?.user_version ?? 0;

  if (currentVersion === 0) {
    // V0 -> V1: Ensure legacy tables have semester/exam/offset columns safely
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
    // V1 -> V2: ExamPeriods table & non-duplicating exam date migration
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
    // V2 -> V3: Dated Manual Adjustments table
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
    // V3 -> V4: Timetable effective-date versioning, lab end period, deduplication, and legacy offset separation
    await db.withTransactionAsync(async () => {
      // Repair any legacy tables if an older buggy build bumped user_version before adding columns
      await ensureColumn(db, 'UserPreferences', 'semester_end', 'TEXT NOT NULL DEFAULT ""');
      await ensureColumn(db, 'UserPreferences', 'exam_start', 'TEXT');
      await ensureColumn(db, 'UserPreferences', 'exam_end', 'TEXT');
      await ensureColumn(db, 'Subjects', 'manual_held_offset', 'INTEGER NOT NULL DEFAULT 0');
      await ensureColumn(db, 'Subjects', 'manual_attended_offset', 'INTEGER NOT NULL DEFAULT 0');
      await ensureColumn(db, 'TimetableSlots', 'end_period_num', 'INTEGER');
      await ensureColumn(db, 'TimetableSlots', 'effective_from', 'TEXT');
      await ensureColumn(db, 'TimetableSlots', 'effective_to', 'TEXT');
      await ensureColumn(db, 'TimetableSlots', 'needs_resolution', 'INTEGER NOT NULL DEFAULT 0');

      // Reconcile v3 rows where dated ManualAdjustments were also added onto Subjects.manual_*_offset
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

      // Deduplicate identical rows only, preserving differing/overlapping subjects for user resolution
      await reconcileActiveSlotsBeforeIndexing(db);

      await db.execAsync('DROP INDEX IF EXISTS idx_unique_active_slot;');
      await db.execAsync(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_active_slot
        ON TimetableSlots(day_of_week, period_num)
        WHERE effective_to IS NULL AND needs_resolution = 0;
      `);

      await assertRequiredColumns(db, 'UserPreferences', REQUIRED_USER_PREF_COLUMNS);
      await assertRequiredColumns(db, 'Subjects', REQUIRED_SUBJECT_COLUMNS);
      await assertRequiredColumns(db, 'TimetableSlots', REQUIRED_TIMETABLE_SLOT_COLUMNS);
      await db.execAsync('PRAGMA user_version = 4;');
    });
  }

  if (currentVersion <= 4) {
    // V4 -> V5: Preserve legacy slot conflicts with needs_resolution instead of dropping subjects
    await db.withTransactionAsync(async () => {
      await ensureColumn(db, 'TimetableSlots', 'needs_resolution', 'INTEGER NOT NULL DEFAULT 0');
      await reconcileActiveSlotsBeforeIndexing(db);

      await db.execAsync('DROP INDEX IF EXISTS idx_unique_active_slot;');
      await db.execAsync(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_active_slot
        ON TimetableSlots(day_of_week, period_num)
        WHERE effective_to IS NULL AND needs_resolution = 0;
      `);

      await assertRequiredColumns(db, 'TimetableSlots', REQUIRED_TIMETABLE_SLOT_COLUMNS);
      await db.execAsync('PRAGMA user_version = 5;');
    });
  }

  // Seed default preferences row
  await db.execAsync(SEED_PREFERENCES_SQL);
}
