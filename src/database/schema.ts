/**
 * The 75 Project — Database Schema (v2.1 / Schema v6)
 * SQLite table definitions supporting stable class_id meetings, time-interval revisions,
 * weekday-scoped period templates, unit-based attendance, and subject aliases.
 */

export const CREATE_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS UserPreferences (
    id INTEGER PRIMARY KEY NOT NULL DEFAULT 1,
    calculation_mode TEXT NOT NULL DEFAULT 'aggregate' CHECK(calculation_mode IN ('aggregate', 'per_subject')),
    semester_start TEXT NOT NULL DEFAULT '',
    semester_end TEXT NOT NULL DEFAULT '',
    exam_start TEXT,
    exam_end TEXT,
    onboarding_complete INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS PeriodTimings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day_of_week TEXT CHECK(day_of_week IS NULL OR day_of_week IN ('Monday','Tuesday','Wednesday','Thursday','Friday','Saturday')),
    period_num INTEGER NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    start_minute INTEGER,
    end_minute INTEGER
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_period_timings_scope
  ON PeriodTimings(COALESCE(day_of_week, ''), period_num);

  CREATE TABLE IF NOT EXISTS Subjects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'theory' CHECK(type IN ('theory', 'lab')),
    manual_held_offset INTEGER NOT NULL DEFAULT 0,
    manual_attended_offset INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS SubjectAliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alias_normalized TEXT NOT NULL UNIQUE,
    subject_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (subject_id) REFERENCES Subjects(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS TimetableSlots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    class_id TEXT NOT NULL DEFAULT '',
    day_of_week TEXT NOT NULL CHECK(day_of_week IN ('Monday','Tuesday','Wednesday','Thursday','Friday','Saturday')),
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
    updated_at TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (subject_id) REFERENCES Subjects(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_slots_day_range
  ON TimetableSlots(day_of_week, effective_from, effective_to);

  CREATE INDEX IF NOT EXISTS idx_slots_class_range
  ON TimetableSlots(class_id, effective_from, effective_to);

  CREATE TABLE IF NOT EXISTS DailyExceptions (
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

  CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_exception_class
  ON DailyExceptions(date, class_id)
  WHERE class_id IS NOT NULL;

  CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_exception_legacy
  ON DailyExceptions(date, period_num, subject_id)
  WHERE class_id IS NULL;

  CREATE TABLE IF NOT EXISTS ExamPeriods (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL
  );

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
`;

export const SEED_PREFERENCES_SQL = `
  INSERT OR IGNORE INTO UserPreferences (id, calculation_mode, semester_start, semester_end, onboarding_complete)
  VALUES (1, 'aggregate', '', '', 0);
`;
