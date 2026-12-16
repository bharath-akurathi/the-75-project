import type { SQLiteDatabase } from 'expo-sqlite';
import {
  addManualAdjustment,
  deleteManualAdjustment,
  getManualAdjustments,
  resetAllData,
} from './queries';
import { subscribeAppReset } from './resetSignal';

describe('queries (V3 manual adjustments, reset, & context)', () => {
  it('adds and deletes dated manual adjustments without mutating legacy offsets', async () => {
    const runAsync = jest.fn().mockResolvedValue({ changes: 1 });
    const getFirstAsync = jest.fn(async (sql: string) => {
      if (sql.includes('FROM students')) return { id: 'stu-1' };
      if (sql.includes('FROM semesters')) return { id: 'sem-1' };
      return null;
    });
    const getAllAsync = jest.fn().mockResolvedValue([]);
    const mockDb = { runAsync, getFirstAsync, getAllAsync } as unknown as SQLiteDatabase;

    const insertedId = await addManualAdjustment(mockDb, {
      subjectId: 'sub-7',
      date: '2026-12-12',
      heldDelta: 1,
      attendedDelta: 1,
      actionType: 'add_held_attended',
      note: '  Makeup class  ',
    });

    expect(typeof insertedId).toBe('string');
    expect(runAsync).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO manual_adjustments'),
      [insertedId, 'stu-1', 'sem-1', 'sub-7', '2026-12-12', 1, 1, 'add_held_attended', 'Makeup class', expect.any(String)]
    );

    await getManualAdjustments(mockDb, 'sub-7');
    expect(getAllAsync).toHaveBeenLastCalledWith(
      expect.stringContaining('AND subject_id = ?'),
      ['stu-1', 'sem-1', 'sub-7']
    );

    await deleteManualAdjustment(mockDb, insertedId);
    expect(runAsync).toHaveBeenLastCalledWith(
      'DELETE FROM manual_adjustments WHERE id = ?;',
      [insertedId]
    );
  });

  it('clears all V3 tables transactionally and emits reset notification', async () => {
    const execAsync = jest.fn().mockResolvedValue(undefined);
    const mockDb = {
      execAsync,
      withTransactionAsync: jest.fn(async (task: () => Promise<void>) => task()),
    } as unknown as SQLiteDatabase;

    const listener = jest.fn();
    const unsub = subscribeAppReset(listener);
    await resetAllData(mockDb);
    unsub();

    expect(execAsync).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM manual_adjustments;'));
    expect(execAsync).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM students;'));
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
