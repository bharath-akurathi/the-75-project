import { getDB, withTransaction } from './db';
import { isSupabaseConfigured, supabase } from '../auth/supabase';
import * as FileSystem from 'expo-file-system';
import NetInfo from '@react-native-community/netinfo';
import { AppState } from 'react-native';
import { generateUuid } from '../utils/uuid';
import { sanitizePayloadForSupabase } from './syncWorker';

/**
 * The 75 Project — Sync Engine (Offline-First Outbox Pattern)
 */

export interface SyncOperation {
  id: string;
  student_id: string;
  entity_type: string;
  operation: 'insert' | 'update' | 'delete';
  payload: any;
}

export async function queueMutation(
  entityType: string,
  operation: 'insert' | 'update' | 'delete',
  payload: any,
  studentId: string,
  localSql: string,
  localParams: any[]
): Promise<void> {
  const syncId = generateUuid();

  await withTransaction(async (db) => {
    await db.runAsync(localSql, localParams);

    await db.runAsync(
      `INSERT INTO pending_sync (id, student_id, entity_type, operation, payload, sync_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', datetime('now'), datetime('now'));`,
      [syncId, studentId, entityType, operation, JSON.stringify(payload)]
    );
  });

  flushOutbox().catch(console.error);
}

export async function undoMutation(
  syncId: string,
  revertSql: string,
  revertParams: any[]
): Promise<boolean> {
  const db = await getDB();
  const pending = await db.getFirstAsync<{ sync_status: string }>(
    'SELECT sync_status FROM pending_sync WHERE id = ?;',
    [syncId]
  );

  if (!pending) return false;

  if (pending.sync_status !== 'pending' && pending.sync_status !== 'error') {
    return false;
  }

  await withTransaction(async (transactionDb) => {
    await transactionDb.runAsync(revertSql, revertParams);
    await transactionDb.runAsync('DELETE FROM pending_sync WHERE id = ?;', [syncId]);
  });

  return true;
}

let isFlushing = false;

export async function flushOutbox(): Promise<void> {
  if (!isSupabaseConfigured || isFlushing) return;

  const state = await NetInfo.fetch();
  if (!state.isConnected) return;

  isFlushing = true;
  try {
    const db = await getDB();

    const pendingItems = await db.getAllAsync<any>(
      `SELECT * FROM pending_sync WHERE sync_status IN ('pending', 'error') ORDER BY created_at ASC;`
    );

    if (pendingItems.length === 0) {
      return;
    }

    const ids = pendingItems.map((item) => item.id);
    await db.runAsync(
      `UPDATE pending_sync SET sync_status = 'syncing' WHERE id IN (${ids.map(() => '?').join(',')});`,
      ids
    );

    for (const item of pendingItems) {
      try {
        const rawPayload = JSON.parse(item.payload);
        const op = String(item.operation || '').toLowerCase();

        if (item.entity_type === 'attendance_records' && rawPayload.evidence_attachment) {
          const localUri = rawPayload.evidence_attachment;
          if (typeof localUri === 'string' && localUri.startsWith('file://')) {
            const session = await supabase.auth.getSession();
            const ownerFolder = session.data.session?.user?.id || rawPayload.student_id;
            const fileName = `${ownerFolder}/${generateUuid()}.jpg`;

            const fileData = await FileSystem.readAsStringAsync(localUri, {
              encoding: 'base64',
            });
            const { data, error: uploadError } = await supabase.storage
              .from('evidence_attachments')
              .upload(fileName, decodeURIComponent(escape(atob(fileData))), {
                contentType: 'image/jpeg',
                upsert: true,
              });

            if (uploadError) throw uploadError;
            rawPayload.evidence_attachment = data.path;
          }
        }

        const payload = sanitizePayloadForSupabase(item.entity_type, rawPayload);
        let error = null;

        if (op === 'insert') {
          const res = await supabase.from(item.entity_type).insert(payload);
          error = res.error;
        } else if (op === 'update' || op === 'upsert') {
          const res = await supabase.from(item.entity_type).upsert(payload);
          error = res.error;
        } else if (op === 'delete') {
          const res = await supabase.from(item.entity_type).delete().eq('id', payload.id);
          error = res.error;
        }

        if (error) {
          if (error.code === '23505' && op === 'insert') {
            // Already exists remotely
          } else {
            throw error;
          }
        }

        await db.runAsync(
          `UPDATE pending_sync SET sync_status = 'synced', updated_at = datetime('now') WHERE id = ?;`,
          [item.id]
        );
      } catch (err: any) {
        await db.runAsync(
          `UPDATE pending_sync
           SET sync_status = 'error',
               retry_count = retry_count + 1,
               last_error = ?,
               updated_at = datetime('now')
           WHERE id = ?;`,
          [err?.message || 'Unknown error', item.id]
        );
      }
    }
  } finally {
    isFlushing = false;
  }
}

export async function migrateGuestToAccount(authUid: string): Promise<void> {
  const db = await getDB();

  const student = await db.getFirstAsync<{ id: string }>(
    `SELECT id FROM students WHERE local_user_id IS NOT NULL AND auth_id IS NULL LIMIT 1;`
  );

  if (!student) return;

  await withTransaction(async (txDb) => {
    await txDb.runAsync(
      `UPDATE students SET auth_id = ?, local_user_id = NULL, updated_at = datetime('now') WHERE id = ?;`,
      [authUid, student.id]
    );
  });

  flushOutbox().catch(console.error);
}

NetInfo.addEventListener((state) => {
  if (state.isConnected) {
    flushOutbox().catch(console.error);
  }
});

AppState.addEventListener('change', (nextAppState) => {
  if (nextAppState === 'active') {
    flushOutbox().catch(console.error);
  }
});

setInterval(() => {
  if (AppState.currentState === 'active') {
    flushOutbox().catch(console.error);
  }
}, 60000);
