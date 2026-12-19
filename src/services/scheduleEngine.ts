/**
 * The 75 Project — Schedule Versioning & Dynamic Numbering Engine
 * Pure logic for edit scopes, revision range splitting, and chronological P1/P2/P3 labeling.
 */

import {
  getNextIsoDate,
  getPreviousIsoDate,
  isValidIsoDate,
} from '../utils/timeHelpers';

export type EditScopeType =
  | 'from_today'
  | 'from_date'
  | 'whole_semester'
  | 'custom_range';

export interface ScheduleScopeSpec {
  type: EditScopeType;
  effectiveFrom: string | null;
  effectiveTo: string | null;
}

export interface ScheduleRevision {
  id: number;
  class_id: string;
  day_of_week: string;
  period_num: number;
  end_period_num: number | null;
  start_minute: number | null;
  end_minute: number | null;
  subject_id: number;
  subject_name?: string;
  subject_type?: 'theory' | 'lab';
  effective_from: string | null;
  effective_to: string | null;
  attendance_units: number;
  needs_resolution: number;
}

export interface NumberedScheduleRevision<T extends ScheduleRevision = ScheduleRevision> {
  revision: T;
  displayPeriodNum: number;
}

export function resolveScopeDates(
  scopeType: EditScopeType,
  todayStr: string,
  customStart?: string | null,
  customEnd?: string | null
): ScheduleScopeSpec {
  if (scopeType === 'whole_semester') {
    return { type: scopeType, effectiveFrom: null, effectiveTo: null };
  }
  if (scopeType === 'from_today') {
    if (!isValidIsoDate(todayStr)) {
      throw new Error('Invalid today date for schedule scope.');
    }
    return { type: scopeType, effectiveFrom: todayStr, effectiveTo: null };
  }
  if (scopeType === 'from_date') {
    const start = customStart?.trim() || '';
    if (!isValidIsoDate(start)) {
      throw new Error('Select a valid start date (YYYY-MM-DD).');
    }
    return { type: scopeType, effectiveFrom: start, effectiveTo: null };
  }

  // custom_range
  const start = customStart?.trim() || '';
  const end = customEnd?.trim() || '';
  if (!isValidIsoDate(start) || !isValidIsoDate(end)) {
    throw new Error('Select valid start and end dates (YYYY-MM-DD).');
  }
  if (end < start) {
    throw new Error('Custom range end date cannot be before start date.');
  }
  return { type: scopeType, effectiveFrom: start, effectiveTo: end };
}

export function doesRevisionOverlapRange(
  rev: Pick<ScheduleRevision, 'effective_from' | 'effective_to'>,
  targetFrom: string | null,
  targetTo: string | null
): boolean {
  if (rev.effective_to && targetFrom && rev.effective_to < targetFrom) {
    return false;
  }
  if (targetTo && rev.effective_from && targetTo < rev.effective_from) {
    return false;
  }
  return true;
}

export function intersectRevisionWithScope(
  existingFrom: string | null | undefined,
  existingTo: string | null | undefined,
  scopeFrom: string | null,
  scopeTo: string | null
): { effectiveFrom: string | null; effectiveTo: string | null; hasOverlap: boolean } {
  const normExFrom = existingFrom ?? null;
  const normExTo = existingTo ?? null;

  const effectiveFrom =
    normExFrom && scopeFrom
      ? normExFrom > scopeFrom
        ? normExFrom
        : scopeFrom
      : normExFrom || scopeFrom || null;

  const effectiveTo =
    normExTo && scopeTo
      ? normExTo < scopeTo
        ? normExTo
        : scopeTo
      : normExTo || scopeTo || null;

  const hasOverlap = !(effectiveFrom && effectiveTo && effectiveFrom > effectiveTo);
  return { effectiveFrom, effectiveTo, hasOverlap };
}

/**
 * Intersects an edit scope with an existing revision's boundaries unless
 * extendBounds is explicitly requested.
 */
export function clampScopeToRevision(
  scope: ScheduleScopeSpec,
  existing: Pick<ScheduleRevision, 'effective_from' | 'effective_to'>,
  extendBounds = false
): ScheduleScopeSpec {
  if (extendBounds) {
    return scope;
  }
  if (scope.type === 'whole_semester') {
    return {
      ...scope,
      effectiveFrom: existing.effective_from ?? null,
      effectiveTo: existing.effective_to ?? null,
    };
  }
  const inter = intersectRevisionWithScope(
    existing.effective_from,
    existing.effective_to,
    scope.effectiveFrom,
    scope.effectiveTo
  );
  if (!inter.hasOverlap) {
    throw new Error('Selected date range does not overlap this class revision.');
  }
  return {
    ...scope,
    effectiveFrom: inter.effectiveFrom,
    effectiveTo: inter.effectiveTo,
  };
}

export interface SplitRevisionResult {
  before: { effective_from: string | null; effective_to: string | null } | null;
  after: { effective_from: string | null; effective_to: string | null } | null;
}

/**
 * Computes remaining non-overlapping portions of an existing revision when replaced
 * or removed over an inclusive edit window [editFrom, editTo].
 */
export function splitRevisionForEditRange(
  existing: { effective_from: string | null; effective_to: string | null },
  editFrom: string | null,
  editTo: string | null
): SplitRevisionResult {
  if (!doesRevisionOverlapRange(existing, editFrom, editTo)) {
    return {
      before: { effective_from: existing.effective_from, effective_to: existing.effective_to },
      after: null,
    };
  }

  let before: { effective_from: string | null; effective_to: string | null } | null = null;
  let after: { effective_from: string | null; effective_to: string | null } | null = null;

  if (editFrom !== null) {
    const beforeEnd = getPreviousIsoDate(editFrom);
    if (!existing.effective_from || existing.effective_from <= beforeEnd) {
      const clampedEnd =
        existing.effective_to && existing.effective_to < beforeEnd
          ? existing.effective_to
          : beforeEnd;
      if (!existing.effective_from || existing.effective_from <= clampedEnd) {
        before = { effective_from: existing.effective_from, effective_to: clampedEnd };
      }
    }
  }

  if (editTo !== null) {
    const afterStart = getNextIsoDate(editTo);
    if (!existing.effective_to || afterStart <= existing.effective_to) {
      const clampedStart =
        existing.effective_from && existing.effective_from > afterStart
          ? existing.effective_from
          : afterStart;
      if (!existing.effective_to || clampedStart <= existing.effective_to) {
        after = { effective_from: clampedStart, effective_to: existing.effective_to };
      }
    }
  }

  return { before, after };
}

/**
 * Sorts eligible revisions chronologically by (start_minute, end_minute, period_num, class_id, id)
 * and assigns sequential display numbers P1, P2, P3... without mutating stored identity.
 */
export function sortAndNumberDayRevisions<T extends ScheduleRevision>(
  revisions: T[]
): Array<T & { displayPeriodNum: number }> {
  const sorted = [...revisions].sort((a, b) => {
    const aStart = a.start_minute ?? Number.MAX_SAFE_INTEGER;
    const bStart = b.start_minute ?? Number.MAX_SAFE_INTEGER;
    if (aStart !== bStart) return aStart - bStart;

    const aEnd = a.end_minute ?? Number.MAX_SAFE_INTEGER;
    const bEnd = b.end_minute ?? Number.MAX_SAFE_INTEGER;
    if (aEnd !== bEnd) return aEnd - bEnd;

    if (a.period_num !== b.period_num) return a.period_num - b.period_num;

    const cmpClass = a.class_id.localeCompare(b.class_id);
    if (cmpClass !== 0) return cmpClass;

    return a.id - b.id;
  });

  return sorted.map((rev, index) => ({
    ...rev,
    displayPeriodNum: index + 1,
  }));
}
