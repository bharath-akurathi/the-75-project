import type { SQLiteDatabase } from 'expo-sqlite';
import {
  addManualAdjustment,
  deleteManualAdjustment,
  getManualAdjustments,
  resetAllData,
  type ManualAdjustment,
} from './queries';

describe('queries (manual adjustments & reset)', () => {
  it('adds a manual adjustment and increments subject offsets inside a transaction', async () => {
    const runAsync = jest.fn().mockResolvedValue({ lastInsertRowId: 42 });
    const mockDb = {
      runAsync,
      withTransactionAsync: jest.fn(async (task: () => Promise<void>) => task()),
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
    expect(runAsync).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('INSERT INTO ManualAdjustments'),
      [7, '2026-12-12', 1, 1, 'add_held_attended', 'Makeup class']
    );
    expect(runAsync).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('UPDATE Subjects'),
      [1, 1, 7]
    );
  });

  it('deletes an existing manual adjustment and reverses its subject offsets', async () => {
    const existing: ManualAdjustment = {
      id: 9,
      subject_id: 3,
      date: '2026-12-11',
      held_delta: -1,
      attended_delta: -1,
      action_type: 'remove_held_attended',
      note: null,
    };
    const runAsync = jest.fn().mockResolvedValue({});
    const mockDb = {
      getFirstAsync: jest.fn().mockResolvedValue(existing),
      runAsync,
      withTransactionAsync: jest.fn(async (task: () => Promise<void>) => task()),
    } as unknown as SQLiteDatabase;

    await deleteManualAdjustment(mockDb, 9);

    expect(runAsync).toHaveBeenNthCalledWith(
      1,
      'DELETE FROM ManualAdjustments WHERE id = ?;',
      [9]
    );
    expect(runAsync).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('UPDATE Subjects'),
      [-1, -1, 3]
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

  it('clears ManualAdjustments during resetAllData', async () => {
    const execAsync = jest.fn().mockResolvedValue(undefined);
    const mockDb = { execAsync } as unknown as SQLiteDatabase;

    await resetAllData(mockDb);
    expect(execAsync).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM ManualAdjustments;'));
  });
});
