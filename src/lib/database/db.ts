import * as SQLite from 'expo-sqlite';
import { migrateDatabase } from './migrations';

/**
 * The 75 Project — Unified Database Provider
 * Uses the exact same database file ('the75.db') as SQLiteProvider in _layout.tsx.
 */

let dbInstance: SQLite.SQLiteDatabase | null = null;
let initPromise: Promise<SQLite.SQLiteDatabase> | null = null;

export async function getDB(): Promise<SQLite.SQLiteDatabase> {
  if (dbInstance) return dbInstance;
  if (!initPromise) {
    initPromise = (async () => {
      const opened = await SQLite.openDatabaseAsync('the75.db');
      await migrateDatabase(opened);
      dbInstance = opened;
      return opened;
    })().finally(() => {
      initPromise = null;
    });
  }
  return initPromise;
}

/**
 * Execute an atomic transaction.
 */
export async function withTransaction<T>(
  work: (db: SQLite.SQLiteDatabase) => Promise<T>
): Promise<T> {
  const db = await getDB();
  let result: T;
  await db.withTransactionAsync(async () => {
    result = await work(db);
  });
  return result!;
}

/**
 * Clears all local user data atomically.
 */
export async function clearDatabase(): Promise<void> {
  const db = await getDB();
  await db.withTransactionAsync(async () => {
    await db.execAsync(`
      DELETE FROM pending_sync;
      DELETE FROM crowd_reports;
      DELETE FROM class_group_members;
      DELETE FROM class_groups;
      DELETE FROM manual_adjustments;
      DELETE FROM attendance_records;
      DELETE FROM daily_overrides;
      DELETE FROM timetable_slots;
      DELETE FROM period_timings;
      DELETE FROM academic_calendar;
      DELETE FROM subjects;
      DELETE FROM semesters;
      DELETE FROM students;
    `);
  });
}
