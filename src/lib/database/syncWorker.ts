import { getDB } from './db';
import { isSupabaseConfigured, supabase } from '../auth/supabase';
import NetInfo from '@react-native-community/netinfo';

const LOCAL_ONLY_ENTITIES = new Set(['period_timings', 'manual_adjustments']);

/**
 * Normalizes local-first SQLite payloads into Supabase-compatible row shapes.
 */
export function sanitizePayloadForSupabase(
  entityType: string,
  rawPayload: Record<string, any>
): Record<string, any> {
  const payload = { ...rawPayload };

  if (entityType === 'subjects') {
    delete payload.manual_held_offset;
    delete payload.manual_attended_offset;
    if (payload.type && payload.type !== 'ug' && payload.type !== 'pg') {
      payload.type = 'ug';
    }
  } else if (entityType === 'timetable_slots') {
    if (
      payload.end_period_num != null &&
      payload.period != null &&
      payload.end_period_num > payload.period &&
      !payload.period_span
    ) {
      payload.period_span = payload.end_period_num - payload.period + 1;
    }
    delete payload.end_period_num;
    delete payload.effective_from;
    delete payload.effective_to;
    delete payload.needs_resolution;
  } else if (entityType === 'academic_calendar') {
    delete payload.end_date;
  } else if (entityType === 'students') {
    if (typeof payload.program_type === 'string') {
      const normalized = payload.program_type.toLowerCase().replace(/\./g, '');
      if (normalized === 'mtech' || normalized === 'idp' || normalized === 'btech') {
        payload.program_type = normalized;
      } else {
        payload.program_type = 'btech';
      }
    }
  } else if (entityType === 'semesters') {
    if (payload.end_date === '' && payload.start_date) {
      payload.end_date = payload.start_date;
    }
  }

  return payload;
}

export async function flushOutbox(): Promise<void> {
  if (!isSupabaseConfigured) return;
  const db = await getDB();

  const netInfo = await NetInfo.fetch();
  if (!netInfo.isConnected) return;

  const session = await supabase.auth.getSession();
  if (!session.data.session) return;

  const pending = await db.getAllAsync<{
    id: string;
    entity_type: string;
    operation: string;
    payload: string;
  }>(
    `SELECT id, entity_type, operation, payload
     FROM pending_sync
     WHERE sync_status IN ('pending', 'error')
     ORDER BY created_at ASC;`
  );

  if (pending.length === 0) return;

  for (const item of pending) {
    try {
      if (LOCAL_ONLY_ENTITIES.has(item.entity_type)) {
        await db.runAsync('DELETE FROM pending_sync WHERE id = ?;', [item.id]);
        continue;
      }

      const rawPayload = JSON.parse(item.payload);
      const op = item.operation.toLowerCase();
      let error = null;

      if (op === 'delete') {
        const { error: e } = await supabase
          .from(item.entity_type)
          .delete()
          .match({ id: rawPayload.id });
        error = e;
      } else {
        const sanitized = sanitizePayloadForSupabase(item.entity_type, rawPayload);
        const { error: e } = await supabase.from(item.entity_type).upsert(sanitized);
        error = e;
      }

      if (error) {
        console.error('Sync error for item', item.id, error);
        await db.runAsync(
          `UPDATE pending_sync
           SET sync_status = 'error', retry_count = retry_count + 1, last_error = ?, updated_at = datetime('now')
           WHERE id = ?;`,
          [error.message || 'Sync error', item.id]
        );
      } else {
        await db.runAsync('DELETE FROM pending_sync WHERE id = ?;', [item.id]);
      }
    } catch (err: any) {
      console.error('Failed to process sync item', item.id, err);
      await db.runAsync(
        `UPDATE pending_sync
         SET sync_status = 'error', retry_count = retry_count + 1, last_error = ?, updated_at = datetime('now')
         WHERE id = ?;`,
        [err?.message || 'Unknown error', item.id]
      );
    }
  }
}
