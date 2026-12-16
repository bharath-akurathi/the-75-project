import type { SQLiteDatabase } from 'expo-sqlite';
import { INITIALIZE_DB_SQL, SEED_PROFILES_SQL } from './schema';
import { generateUuid } from '../utils/uuid';

const CURRENT_SCHEMA_VERSION = 6;
const DEFAULT_AGGREGATE_PROFILE_ID = 'd6b412b1-6a27-4a0b-9df2-51a8bc2e9d29';
const DEFAULT_PER_SUBJECT_PROFILE_ID = 'c8d48e1a-9f44-4b95-a226-7bc2b8813a34';

const REQUIRED_SUBJECT_COLUMNS = [
  'name',
  'type',
  'is_lab',
  'manual_held_offset',
  'manual_attended_offset',
];

const REQUIRED_TIMETABLE_SLOT_COLUMNS = [
  'day_or_day_order',
  'period',
  'end_period_num',
  'subject_id',
  'period_span',
  'effective_from',
  'effective_to',
  'needs_resolution',
];

const REQUIRED_ACADEMIC_CALENDAR_COLUMNS = ['date', 'end_date', 'type', 'description'];

async function getTableNames(db: SQLiteDatabase): Promise<Set<string>> {
  const rows = await db.getAllAsync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table';"
  );
  return new Set(rows.map((r) => r.name));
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
    throw new Error(
      `Migration verification failed for ${tableName}: missing columns ${missing.join(', ')}`
    );
  }
}

function getInitializeTablesOnlySql(): string {
  return INITIALIZE_DB_SQL.replace(/CREATE UNIQUE INDEX IF NOT EXISTS[\s\S]*?;/g, '');
}

/**
 * Deduplicates exact active slot copies while preserving distinct conflicting subjects
 * on the same day/period range via needs_resolution = 1 for user resolution.
 */
async function reconcileActiveSlotsBeforeIndexing(db: SQLiteDatabase): Promise<void> {
  const activeRows = await db.getAllAsync<{
    id: string;
    student_id: string;
    semester_id: string;
    day_or_day_order: string;
    period: number;
    end_period_num: number | null;
    subject_id: string;
  }>(
    `SELECT id, student_id, semester_id, day_or_day_order, period, end_period_num, subject_id
     FROM timetable_slots
     WHERE effective_to IS NULL
     ORDER BY created_at ASC, id ASC;`
  );

  const seenExact = new Set<string>();
  const duplicateIds: string[] = [];
  const uniqueRows: typeof activeRows = [];

  for (const row of activeRows) {
    const endPeriod = row.end_period_num ?? row.period;
    const key = `${row.student_id}|${row.semester_id}|${row.day_or_day_order}|${row.period}|${endPeriod}|${row.subject_id}`;
    if (seenExact.has(key)) {
      duplicateIds.push(row.id);
    } else {
      seenExact.add(key);
      uniqueRows.push(row);
    }
  }

  for (const dupId of duplicateIds) {
    await db.runAsync('DELETE FROM timetable_slots WHERE id = ?;', [dupId]);
  }

  const conflictIds = new Set<string>();
  for (let i = 0; i < uniqueRows.length; i++) {
    for (let j = i + 1; j < uniqueRows.length; j++) {
      const a = uniqueRows[i];
      const b = uniqueRows[j];
      if (
        a.student_id !== b.student_id ||
        a.semester_id !== b.semester_id ||
        a.day_or_day_order !== b.day_or_day_order
      ) {
        continue;
      }
      const aEnd = a.end_period_num ?? a.period;
      const bEnd = b.end_period_num ?? b.period;
      if (a.period <= bEnd && b.period <= aEnd) {
        conflictIds.add(a.id);
        conflictIds.add(b.id);
      }
    }
  }

  for (const conflictId of conflictIds) {
    await db.runAsync('UPDATE timetable_slots SET needs_resolution = 1 WHERE id = ?;', [conflictId]);
  }
}

/**
 * Safely migrates V1/V2 local SQLite tables (UserPreferences, Subjects, TimetableSlots,
 * DailyExceptions, ExamPeriods, PeriodTimings, ManualAdjustments) into the V3 UUID schema
 * without discarding user history or failing on SQLite's case-insensitive table names.
 */
async function migrateLegacyV1V2ToV3IfPresent(db: SQLiteDatabase): Promise<boolean> {
  const existingTables = await getTableNames(db);
  const hasV3Students = existingTables.has('students');
  const hasLegacyPascalPrefs = existingTables.has('UserPreferences');
  const hasLegacyLowerPrefs = existingTables.has('user_preferences');

  if (hasV3Students || (!hasLegacyPascalPrefs && !hasLegacyLowerPrefs)) {
    return false;
  }

  const legacyTablesToMove = [
    'UserPreferences',
    'PeriodTimings',
    'Subjects',
    'TimetableSlots',
    'DailyExceptions',
    'ExamPeriods',
    'ManualAdjustments',
    'user_preferences',
    'period_timings',
    'subjects',
    'timetable',
    'daily_exceptions',
    'exam_periods',
  ];

  await db.withTransactionAsync(async () => {
    const movedTables: string[] = [];
    for (const tbl of legacyTablesToMove) {
      if (existingTables.has(tbl)) {
        const tempName = `_legacy_v2_${tbl}`;
        await db.execAsync(`ALTER TABLE "${tbl}" RENAME TO "${tempName}";`);
        movedTables.push(tempName);
      }
    }

    await db.execAsync(getInitializeTablesOnlySql());
    await db.execAsync(SEED_PROFILES_SQL);

    const movedSet = new Set(movedTables);
    const prefsTable = movedSet.has('_legacy_v2_UserPreferences')
      ? '_legacy_v2_UserPreferences'
      : '_legacy_v2_user_preferences';

    const legacyPrefs = await db.getFirstAsync<{
      calculation_mode?: string;
      semester_start?: string;
      semester_end?: string;
      exam_start?: string | null;
      exam_end?: string | null;
      onboarding_complete?: number;
    }>(`SELECT * FROM "${prefsTable}" LIMIT 1;`);

    const studentId = generateUuid();
    const localUserId = generateUuid();
    const semesterId = generateUuid();
    const mode = legacyPrefs?.calculation_mode === 'per_subject' ? 'per_subject' : 'aggregate';
    const profileId =
      mode === 'per_subject' ? DEFAULT_PER_SUBJECT_PROFILE_ID : DEFAULT_AGGREGATE_PROFILE_ID;
    const onboardingComplete = (legacyPrefs?.onboarding_complete ?? 0) === 1;
    const now = new Date().toISOString();

    await db.runAsync(
      `INSERT INTO students (id, local_user_id, year, program_type, branch, regulation_profile_id, current_semester_id, created_at, updated_at)
       VALUES (?, ?, 1, 'btech', 'CSE', ?, ?, ?, ?);`,
      [studentId, localUserId, profileId, onboardingComplete ? semesterId : null, now, now]
    );

    if (legacyPrefs?.semester_start) {
      await db.runAsync(
        `INSERT INTO semesters (id, student_id, semester_number, start_date, end_date, exam_start_date, exam_end_date, is_active, regulation_profile_id, created_at, updated_at)
         VALUES (?, ?, 1, ?, ?, ?, ?, 1, ?, ?, ?);`,
        [
          semesterId,
          studentId,
          legacyPrefs.semester_start,
          legacyPrefs.semester_end ?? '',
          legacyPrefs.exam_start ?? null,
          legacyPrefs.exam_end ?? null,
          profileId,
          now,
          now,
        ]
      );
    } else {
      await db.runAsync(
        `INSERT INTO semesters (id, student_id, semester_number, start_date, end_date, is_active, regulation_profile_id, created_at, updated_at)
         VALUES (?, ?, 1, '', '', 1, ?, ?, ?);`,
        [semesterId, studentId, profileId, now, now]
      );
    }

    const subjectIdMap = new Map<number, string>();
    const subjectsTable = movedSet.has('_legacy_v2_Subjects')
      ? '_legacy_v2_Subjects'
      : movedSet.has('_legacy_v2_subjects')
        ? '_legacy_v2_subjects'
        : null;

    if (subjectsTable) {
      const legacySubjects = await db.getAllAsync<{
        id: number;
        name: string;
        type?: string;
        manual_held_offset?: number;
        manual_attended_offset?: number;
      }>(`SELECT * FROM "${subjectsTable}";`);

      for (const s of legacySubjects) {
        const newSubjId = generateUuid();
        subjectIdMap.set(s.id, newSubjId);
        const isLab = s.type === 'lab' ? 1 : 0;
        await db.runAsync(
          `INSERT INTO subjects (id, student_id, semester_id, name, type, is_lab, manual_held_offset, manual_attended_offset, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
          [
            newSubjId,
            studentId,
            semesterId,
            s.name,
            isLab ? 'lab' : 'theory',
            isLab,
            s.manual_held_offset ?? 0,
            s.manual_attended_offset ?? 0,
            now,
            now,
          ]
        );
      }
    }

    const periodTimingMap = new Map<number, { start_time: string; end_time: string }>();
    const timingsTable = movedSet.has('_legacy_v2_PeriodTimings')
      ? '_legacy_v2_PeriodTimings'
      : movedSet.has('_legacy_v2_period_timings')
        ? '_legacy_v2_period_timings'
        : null;

    if (timingsTable) {
      const timings = await db.getAllAsync<{
        period_num: number;
        start_time: string;
        end_time: string;
      }>(`SELECT * FROM "${timingsTable}";`);

      for (const t of timings) {
        periodTimingMap.set(t.period_num, { start_time: t.start_time, end_time: t.end_time });
        await db.runAsync(
          `INSERT OR REPLACE INTO period_timings (id, student_id, semester_id, period_num, start_time, end_time, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
          [generateUuid(), studentId, semesterId, t.period_num, t.start_time, t.end_time, now, now]
        );
      }
    }

    const slotsTable = movedSet.has('_legacy_v2_TimetableSlots')
      ? '_legacy_v2_TimetableSlots'
      : movedSet.has('_legacy_v2_timetable')
        ? '_legacy_v2_timetable'
        : null;

    if (slotsTable) {
      const legacySlots = await db.getAllAsync<{
        day_of_week: string;
        period_num: number;
        end_period_num?: number | null;
        subject_id: number;
        effective_from?: string | null;
        effective_to?: string | null;
        needs_resolution?: number;
      }>(`SELECT * FROM "${slotsTable}";`);

      for (const sl of legacySlots) {
        const mappedSubjectId = subjectIdMap.get(sl.subject_id);
        if (!mappedSubjectId) continue;
        const startP = sl.period_num;
        const endP =
          sl.end_period_num != null && sl.end_period_num > startP ? sl.end_period_num : null;
        const span = endP ? endP - startP + 1 : 1;
        const timingStart = periodTimingMap.get(startP)?.start_time ?? null;
        const timingEnd = periodTimingMap.get(endP ?? startP)?.end_time ?? null;

        await db.runAsync(
          `INSERT INTO timetable_slots (
             id, student_id, semester_id, day_or_day_order, period, end_period_num,
             start_time, end_time, subject_id, is_lab, period_span,
             effective_from, effective_to, needs_resolution, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
          [
            generateUuid(),
            studentId,
            semesterId,
            sl.day_of_week,
            startP,
            endP,
            timingStart,
            timingEnd,
            mappedSubjectId,
            span > 1 ? 1 : 0,
            span,
            sl.effective_from ?? null,
            sl.effective_to ?? null,
            sl.needs_resolution ?? 0,
            now,
            now,
          ]
        );
      }
    }

    const exceptionsTable = movedSet.has('_legacy_v2_DailyExceptions')
      ? '_legacy_v2_DailyExceptions'
      : movedSet.has('_legacy_v2_daily_exceptions')
        ? '_legacy_v2_daily_exceptions'
        : null;

    if (exceptionsTable) {
      const legacyEx = await db.getAllAsync<{
        date: string;
        period_num: number;
        subject_id: number;
        status: string;
      }>(`SELECT * FROM "${exceptionsTable}";`);

      for (const ex of legacyEx) {
        const mappedSubjectId = subjectIdMap.get(ex.subject_id);
        if (!mappedSubjectId) continue;
        if (ex.status === 'cancelled') {
          await db.runAsync(
            `INSERT INTO daily_overrides (id, student_id, semester_id, date, period, status, original_subject_id, source, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'cancelled', ?, 'personal', ?, ?);`,
            [generateUuid(), studentId, semesterId, ex.date, ex.period_num, mappedSubjectId, now, now]
          );
        } else if (ex.status === 'absent' || ex.status === 'present') {
          await db.runAsync(
            `INSERT OR IGNORE INTO attendance_records (id, student_id, semester_id, date, period, subject_id, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            [
              generateUuid(),
              studentId,
              semesterId,
              ex.date,
              ex.period_num,
              mappedSubjectId,
              ex.status,
              now,
              now,
            ]
          );
        }
      }
    }

    const examsTable = movedSet.has('_legacy_v2_ExamPeriods')
      ? '_legacy_v2_ExamPeriods'
      : movedSet.has('_legacy_v2_exam_periods')
        ? '_legacy_v2_exam_periods'
        : null;

    let migratedExamCount = 0;
    if (examsTable) {
      const legacyExams = await db.getAllAsync<{
        name?: string;
        start_date: string;
        end_date?: string | null;
      }>(`SELECT * FROM "${examsTable}";`);

      for (const ep of legacyExams) {
        await db.runAsync(
          `INSERT INTO academic_calendar (id, student_id, semester_id, date, end_date, type, description, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'exam', ?, ?, ?);`,
          [
            generateUuid(),
            studentId,
            semesterId,
            ep.start_date,
            ep.end_date ?? ep.start_date,
            ep.name ?? 'Exam',
            now,
            now,
          ]
        );
        migratedExamCount++;
      }
    }

    if (migratedExamCount === 0 && legacyPrefs?.exam_start && legacyPrefs?.exam_end) {
      await db.runAsync(
        `INSERT INTO academic_calendar (id, student_id, semester_id, date, end_date, type, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'exam', 'Migrated Exam', ?, ?);`,
        [generateUuid(), studentId, semesterId, legacyPrefs.exam_start, legacyPrefs.exam_end, now, now]
      );
    }

    if (movedSet.has('_legacy_v2_ManualAdjustments')) {
      const adjustments = await db.getAllAsync<{
        subject_id: number;
        date: string;
        held_delta: number;
        attended_delta: number;
        action_type: string;
        note?: string | null;
      }>('SELECT * FROM "_legacy_v2_ManualAdjustments";');

      for (const adj of adjustments) {
        const mappedSubjectId = subjectIdMap.get(adj.subject_id);
        if (!mappedSubjectId) continue;
        await db.runAsync(
          `INSERT INTO manual_adjustments (id, student_id, semester_id, subject_id, date, held_delta, attended_delta, action_type, note, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
          [
            generateUuid(),
            studentId,
            semesterId,
            mappedSubjectId,
            adj.date,
            adj.held_delta,
            adj.attended_delta,
            adj.action_type,
            adj.note ?? null,
            now,
          ]
        );
      }

      // Reconcile older v3 legacy offset double-count if offsets included dated adjustments
      await db.runAsync(`
        UPDATE subjects
        SET manual_held_offset = manual_held_offset - COALESCE((
              SELECT SUM(held_delta) FROM manual_adjustments WHERE manual_adjustments.subject_id = subjects.id
            ), 0),
            manual_attended_offset = manual_attended_offset - COALESCE((
              SELECT SUM(attended_delta) FROM manual_adjustments WHERE manual_adjustments.subject_id = subjects.id
            ), 0)
        WHERE EXISTS (
          SELECT 1 FROM manual_adjustments WHERE manual_adjustments.subject_id = subjects.id
        );
      `);
    }

    for (const tempTable of movedTables) {
      await db.execAsync(`DROP TABLE IF EXISTS "${tempTable}";`);
    }
  });

  return true;
}

export async function migrateDatabase(db: SQLiteDatabase): Promise<void> {
  await db.execAsync('PRAGMA journal_mode = WAL;');
  await db.execAsync('PRAGMA foreign_keys = ON;');

  const migratedLegacy = await migrateLegacyV1V2ToV3IfPresent(db);

  // Create missing base V3 tables without enforcing idx_unique_active_slot before deduplication
  await db.execAsync(getInitializeTablesOnlySql());
  await db.execAsync(SEED_PROFILES_SQL);

  const versionRow = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;');
  const currentVersion = versionRow?.user_version ?? 0;

  if (migratedLegacy || currentVersion < CURRENT_SCHEMA_VERSION) {
    await db.withTransactionAsync(async () => {
      await ensureColumn(db, 'subjects', 'manual_held_offset', 'INTEGER NOT NULL DEFAULT 0');
      await ensureColumn(db, 'subjects', 'manual_attended_offset', 'INTEGER NOT NULL DEFAULT 0');

      await ensureColumn(db, 'timetable_slots', 'end_period_num', 'INTEGER');
      await ensureColumn(db, 'timetable_slots', 'effective_from', 'TEXT');
      await ensureColumn(db, 'timetable_slots', 'effective_to', 'TEXT');
      await ensureColumn(db, 'timetable_slots', 'needs_resolution', 'INTEGER NOT NULL DEFAULT 0');

      await ensureColumn(db, 'academic_calendar', 'end_date', 'TEXT');

      // Normalize end_period_num when period_span > 1 was imported previously
      await db.runAsync(
        `UPDATE timetable_slots
         SET end_period_num = period + period_span - 1
         WHERE period_span > 1 AND end_period_num IS NULL;`
      );

      await reconcileActiveSlotsBeforeIndexing(db);

      await db.execAsync('DROP INDEX IF EXISTS idx_unique_active_slot;');
      await db.execAsync(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_active_slot
        ON timetable_slots(student_id, semester_id, day_or_day_order, period)
        WHERE effective_to IS NULL AND needs_resolution = 0;
      `);

      await assertRequiredColumns(db, 'subjects', REQUIRED_SUBJECT_COLUMNS);
      await assertRequiredColumns(db, 'timetable_slots', REQUIRED_TIMETABLE_SLOT_COLUMNS);
      await assertRequiredColumns(db, 'academic_calendar', REQUIRED_ACADEMIC_CALENDAR_COLUMNS);
      await db.execAsync(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
    });
  } else {
    await db.execAsync(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_active_slot
      ON timetable_slots(student_id, semester_id, day_or_day_order, period)
      WHERE effective_to IS NULL AND needs_resolution = 0;
    `);
  }
}
