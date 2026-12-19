import { intervalsOverlap } from '../utils/timeHelpers';

export interface EligibleSlotInput {
  id?: number;
  class_id?: string;
  period_num: number;
  end_period_num?: number | null;
  start_minute?: number | null;
  end_minute?: number | null;
  subject_id: number;
  effective_from?: string | null;
  effective_to?: string | null;
  attendance_units?: number;
  needs_resolution?: number;
}

/**
 * Selects eligible schedule slots for a single calendar date using identical rules
 * across Today dashboard queries, Insights, exports, and the attendance calculation engine.
 * Sorts chronologically by start_minute, end_minute, period_num, class_id, and id.
 */
export function selectEligibleSlotsForDay<T extends EligibleSlotInput>(
  daySlots: T[],
  dateStr?: string
): T[] {
  const activeOnDate = daySlots
    .filter((slot) => {
      if (dateStr) {
        if (slot.effective_from && dateStr < slot.effective_from) return false;
        if (slot.effective_to && dateStr > slot.effective_to) return false;
      } else if ((slot.effective_to ?? null) !== null) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      const aStart = a.start_minute ?? Number.MAX_SAFE_INTEGER;
      const bStart = b.start_minute ?? Number.MAX_SAFE_INTEGER;
      if (aStart !== bStart) return aStart - bStart;

      const aEnd = a.end_minute ?? Number.MAX_SAFE_INTEGER;
      const bEnd = b.end_minute ?? Number.MAX_SAFE_INTEGER;
      if (aEnd !== bEnd) return aEnd - bEnd;

      if (a.period_num !== b.period_num) return a.period_num - b.period_num;

      if ((a.id ?? 0) !== (b.id ?? 0)) return (a.id ?? 0) - (b.id ?? 0);

      return (a.class_id ?? '').localeCompare(b.class_id ?? '');
    });

  const selected: T[] = [];
  const occupiedIntervals: Array<{ start: number; end: number }> = [];
  const occupiedPeriods = new Set<number>();
  const seenConflictKeys = new Set<string>();

  for (const slot of activeOnDate) {
    const startP = slot.period_num;
    const endP =
      slot.end_period_num != null && slot.end_period_num > startP
        ? slot.end_period_num
        : startP;

    if ((slot.needs_resolution ?? 0) === 1) {
      const conflictKey = `${slot.class_id || `${startP}|${endP}`}|${slot.subject_id}`;
      if (seenConflictKeys.has(conflictKey)) continue;
      seenConflictKeys.add(conflictKey);
      selected.push(slot);
      continue;
    }

    const hasTimes =
      slot.start_minute !== null &&
      slot.start_minute !== undefined &&
      slot.end_minute !== null &&
      slot.end_minute !== undefined &&
      slot.end_minute > slot.start_minute;

    if (hasTimes) {
      const sMin = slot.start_minute!;
      const eMin = slot.end_minute!;
      const overlapsTime = occupiedIntervals.some((occ) =>
        intervalsOverlap(sMin, eMin, occ.start, occ.end)
      );
      if (overlapsTime) continue;
      occupiedIntervals.push({ start: sMin, end: eMin });
      selected.push(slot);
    } else {
      let overlapsPeriod = false;
      for (let p = startP; p <= endP; p++) {
        if (occupiedPeriods.has(p)) {
          overlapsPeriod = true;
          break;
        }
      }
      if (overlapsPeriod) continue;
      for (let p = startP; p <= endP; p++) {
        occupiedPeriods.add(p);
      }
      selected.push(slot);
    }
  }

  return selected;
}
