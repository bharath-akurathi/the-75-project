import type { SQLiteDatabase } from 'expo-sqlite';
import {
  addManualAdjustment,
  deleteManualAdjustment,
  getManualAdjustments,
  resetAllData,
  type ManualAdjustment,
} from './queries';

describe('queries (manual adjustments & reset)', () => {
  it('adds a manual adjustment without mutating legacy undated subject offsets', async () => {
    const runAsync = jest.fn().mockResolvedValue({ lastInsertRowId: 42 });
    const mockDb = {
      runAsync,
    } as unknown as SQLiteDatabase;

    const insertedId = await addManualAdjustment(mockDb, {
      subjectId: 7,
      date: '2026-12-12',
      heldDelta: 1,
      attendedDelta: 1,
      actionType: 'add_held_attended',
      note: '  Makeup class  ',
    });

    expect(insertedId).toBe(42);
    expect(runAsync).toHaveBeenCalledTimes(1);
    expect(runAsync).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ManualAdjustments'),
      [7, '2026-12-12', 1, 1, 'add_held_attended', 'Makeup class']
    );
  });

  it('deletes a manual adjustment row without altering Subjects legacy offsets', async () => {
    const runAsync = jest.fn().mockResolvedValue({});
    const mockDb = {
      runAsync,
    } as unknown as SQLiteDatabase;

    await deleteManualAdjustment(mockDb, 9);

    expect(runAsync).toHaveBeenCalledTimes(1);
    expect(runAsync).toHaveBeenCalledWith(
      'DELETE FROM ManualAdjustments WHERE id = ?;',
      [9]
    );
  });

  it('fetches manual adjustments optionally filtered by subject', async () => {
    const getAllAsync = jest.fn().mockResolvedValue([]);
    const mockDb = { getAllAsync } as unknown as SQLiteDatabase;

    await getManualAdjustments(mockDb);
    expect(getAllAsync).toHaveBeenLastCalledWith(
      'SELECT * FROM ManualAdjustments ORDER BY date DESC, id DESC;'
    );

    await getManualAdjustments(mockDb, 5);
    expect(getAllAsync).toHaveBeenLastCalledWith(
      'SELECT * FROM ManualAdjustments WHERE subject_id = ? ORDER BY date DESC, id DESC;',
      [5]
    );
  });

  it('clears ManualAdjustments during transactional resetAllData', async () => {
    const execAsync = jest.fn().mockResolvedValue(undefined);
    const mockDb = {
      execAsync,
      withTransactionAsync: jest.fn(async (task: () => Promise<void>) => task()),
    } as unknown as SQLiteDatabase;

    await resetAllData(mockDb);
    expect(execAsync).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM ManualAdjustments;'));
  });
});
