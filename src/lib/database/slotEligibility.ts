export interface EligibleSlotInput {
  id?: string | number;
  period_num: number;
  end_period_num?: number | null;
  subject_id: string | number;
  subject_name?: string;
  effective_from?: string | null;
  effective_to?: string | null;
  needs_resolution?: number;
}

/**
 * Selects eligible schedule slots for a single calendar date using identical rules
 * across Today dashboard queries and the attendance calculation engine.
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
      if (a.period_num !== b.period_num) return a.period_num - b.period_num;
      if (a.subject_name && b.subject_name && a.subject_name !== b.subject_name) {
        return a.subject_name.localeCompare(b.subject_name);
      }
      return String(a.id ?? '').localeCompare(String(b.id ?? ''));
    });

  const selected: T[] = [];
  const occupiedPeriods = new Set<number>();
  const seenConflictKeys = new Set<string>();

  for (const slot of activeOnDate) {
    const startP = slot.period_num;
    const endP =
      slot.end_period_num != null && slot.end_period_num > startP
        ? slot.end_period_num
        : startP;

    if ((slot.needs_resolution ?? 0) === 1) {
      // Preserve unresolved or historical conflict slots until explicitly replaced
      const conflictKey = `${startP}|${endP}|${slot.subject_id}`;
      if (seenConflictKeys.has(conflictKey)) continue;
      seenConflictKeys.add(conflictKey);
      selected.push(slot);
      continue;
    }

    let overlaps = false;
    for (let p = startP; p <= endP; p++) {
      if (occupiedPeriods.has(p)) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) continue;

    for (let p = startP; p <= endP; p++) {
      occupiedPeriods.add(p);
    }
    selected.push(slot);
  }

  return selected;
}
