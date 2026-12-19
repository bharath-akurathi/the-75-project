/**
 * The 75 Project — AI Import Diff & Review Modal
 * Enforces omitted-day confirmation, affected attendance mark reconciliation,
 * duplicate/type-mismatch/abbreviation subject review, moved-meeting mapping,
 * and final date scope preview before atomic save.
 */

import React from 'react';
import {
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Colors } from '@/theme/colors';
import { BorderRadius, Spacing } from '@/theme/spacing';
import { Typography } from '@/theme/typography';
import { formatMinutesRange, type ValidWeekday } from '@/utils/timeHelpers';
import type {
  ImportPlan,
  ReconcileMarksMode,
  SubjectResolutionChoice,
} from '@/services/timetableImport';

interface ImportReviewModalProps {
  visible: boolean;
  plan: ImportPlan | null;
  onResolveSubject: (normalizedKey: string, choice: SubjectResolutionChoice) => void;
  onResolveMeeting: (incomingIndex: number, targetSlotId: number | 'new') => void;
  onConfirmFreeDay?: (day: ValidWeekday) => void;
  onSelectReconcileMarks?: (mode: ReconcileMarksMode) => void;
  onSwitchToMerge: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ImportReviewModal({
  visible,
  plan,
  onResolveSubject,
  onResolveMeeting,
  onConfirmFreeDay,
  onSelectReconcileMarks,
  onSwitchToMerge,
  onConfirm,
  onCancel,
}: ImportReviewModalProps) {
  const insets = useSafeAreaInsets();
  if (!plan) return null;

  const rangeLabel = `${plan.scope.effectiveFrom ?? 'Semester Start'} → ${plan.scope.effectiveTo ?? 'Open-ended'}`;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onCancel}>
      <View style={styles.container}>
        <View
          style={[
            styles.header,
            Platform.OS !== 'ios' && { paddingTop: Math.max(insets.top, Spacing['2xl']) },
          ]}
        >
          <View>
            <Text style={styles.title}>Review Timetable Plan</Text>
            <Text style={styles.subtitle}>
              {plan.mode === 'replace' ? 'Full Replacement' : 'Merge'} · {rangeLabel}
            </Text>
          </View>
          <TouchableOpacity onPress={onCancel} style={styles.closeBtn}>
            <Ionicons name="close" size={24} color={Colors.dark.text} />
          </TouchableOpacity>
        </View>

        <ScrollView style={styles.scroll} showsVerticalScrollIndicator={false}>
          {/* Summary counts */}
          <View style={styles.summaryGrid}>
            <View style={styles.statBox}>
              <Text style={styles.statVal}>{plan.summary.reusedSubjectsCount}</Text>
              <Text style={styles.statLbl}>Reused Subj</Text>
            </View>
            <View style={styles.statBox}>
              <Text style={styles.statVal}>{plan.summary.newSubjectsCount}</Text>
              <Text style={styles.statLbl}>New Subj</Text>
            </View>
            <View style={styles.statBox}>
              <Text style={[styles.statVal, { color: Colors.success }]}>
                +{plan.summary.addedSessionsCount}
              </Text>
              <Text style={styles.statLbl}>Added</Text>
            </View>
            <View style={styles.statBox}>
              <Text style={[styles.statVal, { color: Colors.accent }]}>
                {plan.summary.movedSessionsCount}
              </Text>
              <Text style={styles.statLbl}>Moved</Text>
            </View>
            <View style={styles.statBox}>
              <Text style={[styles.statVal, { color: Colors.danger }]}>
                -{plan.summary.retiredSessionsCount}
              </Text>
              <Text style={styles.statLbl}>Retired</Text>
            </View>
          </View>

          {/* Blocking errors */}
          {plan.blockingErrors.length > 0 && (
            <View style={styles.errorCard}>
              <Text style={styles.sectionTitle}>Action Required</Text>
              {plan.blockingErrors.map((err, i) => (
                <Text key={i} style={styles.errorLine}>
                  • {err}
                </Text>
              ))}
              {plan.mode === 'replace' && (
                <TouchableOpacity style={styles.switchBtn} onPress={onSwitchToMerge}>
                  <Text style={styles.switchBtnText}>Switch to Merge Mode</Text>
                </TouchableOpacity>
              )}
            </View>
          )}

          {/* Omitted weekday confirmations */}
          {plan.mode === 'replace' && plan.omittedDays.length > 0 && onConfirmFreeDay && (
            <View style={styles.reviewCard}>
              <Text style={styles.reviewTitle}>Confirm Omitted Weekdays</Text>
              <Text style={styles.infoDesc}>
                Confirm which omitted days genuinely have no classes (or switch to Merge):
              </Text>
              {plan.omittedDays.map((day) => (
                <TouchableOpacity
                  key={day}
                  style={styles.choiceBtn}
                  onPress={() => onConfirmFreeDay(day)}
                >
                  <Text style={styles.choiceBtnText}>Confirm {day} as Free Day</Text>
                </TouchableOpacity>
              ))}
            </View>
          )}

          {/* Historical attendance mark reconciliation (Bug 4) */}
          {plan.affectedMarks.length > 0 && (
            <View style={styles.reviewCard}>
              <Text style={styles.reviewTitle}>
                Reconcile {plan.affectedMarks.length} Marked Occurrence(s)
              </Text>
              {plan.affectedMarks.slice(0, 4).map((am) => (
                <Text key={am.exception.id} style={styles.markLine}>
                  • {am.exception.date} · {am.subjectName} ({am.exception.status})
                </Text>
              ))}
              {onSelectReconcileMarks && (
                <>
                  <TouchableOpacity
                    style={[
                      styles.choiceBtn,
                      plan.reconcileMarksMode === 'after_last_mark' && styles.choiceBtnSelected,
                    ]}
                    onPress={() => onSelectReconcileMarks('after_last_mark')}
                  >
                    <Text style={styles.choiceBtnText}>
                      Start new schedule after last recorded mark (Preserves all prior counts)
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.choiceBtn,
                      plan.reconcileMarksMode === 'preserve_occurrences' && styles.choiceBtnSelected,
                    ]}
                    onPress={() => onSelectReconcileMarks('preserve_occurrences')}
                  >
                    <Text style={styles.choiceBtnText}>
                      Preserve recorded occurrence(s) on those exact dates
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.choiceBtnDanger,
                      plan.reconcileMarksMode === 'discard_marks' && styles.choiceBtnSelected,
                    ]}
                    onPress={() => onSelectReconcileMarks('discard_marks')}
                  >
                    <Text style={styles.choiceBtnDangerText}>
                      Discard affected attendance mark(s)
                    </Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          )}

          {/* Subject ambiguity / type mismatch / duplicate resolution */}
          {plan.subjectReviews.map((rev) => (
            <View key={rev.normalizedKey} style={styles.reviewCard}>
              <Text style={styles.reviewTitle}>
                {rev.reason === 'type_mismatch'
                  ? 'Type Mismatch'
                  : rev.reason === 'duplicate_existing'
                    ? 'Multiple Matching Subjects'
                    : 'Possible Abbreviation'}
                : &quot;{rev.rawName}&quot; ({rev.isLab ? 'Lab' : 'Theory'})
              </Text>
              {rev.candidates.map((cand) => (
                <TouchableOpacity
                  key={cand.id}
                  style={styles.choiceBtn}
                  onPress={() =>
                    onResolveSubject(rev.normalizedKey, {
                      action: 'reuse',
                      subjectId: cand.id,
                      saveAlias: rev.reason === 'abbreviation',
                    })
                  }
                >
                  <Text style={styles.choiceBtnText}>
                    Match existing &quot;{cand.name}&quot; (#{cand.id}, {cand.type})
                  </Text>
                </TouchableOpacity>
              ))}
              <TouchableOpacity
                style={styles.choiceBtnSecondary}
                onPress={() =>
                  onResolveSubject(rev.normalizedKey, {
                    action: 'create_new',
                    name:
                      rev.reason === 'type_mismatch' &&
                      rev.isLab &&
                      !rev.rawName.toLowerCase().includes('lab')
                        ? `${rev.rawName} Lab`
                        : rev.rawName,
                    type: rev.isLab ? 'lab' : 'theory',
                  })
                }
              >
                <Text style={styles.choiceBtnSecondaryText}>
                  Create separate {rev.isLab ? 'lab' : 'theory'} subject
                </Text>
              </TouchableOpacity>
            </View>
          ))}

          {/* Ambiguous moved meetings */}
          {plan.ambiguousMeetings.map((amb) => (
            <View key={amb.incomingSlotIndex} style={styles.reviewCard}>
              <Text style={styles.reviewTitle}>
                Map moved class: {amb.subjectName} ({amb.incomingSlot.day}{' '}
                {formatMinutesRange(amb.incomingSlot.start_minute, amb.incomingSlot.end_minute)})
              </Text>
              {amb.candidateExistingSlots.map((cand) => (
                <TouchableOpacity
                  key={cand.id}
                  style={styles.choiceBtn}
                  onPress={() => onResolveMeeting(amb.incomingSlotIndex, cand.id)}
                >
                  <Text style={styles.choiceBtnText}>
                    Move from {cand.day_of_week}{' '}
                    {formatMinutesRange(cand.start_minute, cand.end_minute)} (preserves {cand.attendance_units ?? 1} unit)
                  </Text>
                </TouchableOpacity>
              ))}
              <TouchableOpacity
                style={styles.choiceBtnSecondary}
                onPress={() => onResolveMeeting(amb.incomingSlotIndex, 'new')}
              >
                <Text style={styles.choiceBtnSecondaryText}>Treat as a brand-new meeting</Text>
              </TouchableOpacity>
            </View>
          ))}

          {plan.laterPlannedRevisions.length > 0 && !plan.supersedeFuture && (
            <View style={styles.infoCard}>
              <Text style={styles.infoTitle}>
                {plan.laterPlannedRevisions.length} future planned revision(s) protected
              </Text>
              <Text style={styles.infoDesc}>
                Incoming revisions automatically stop before your next scheduled future change ({rangeLabel}).
              </Text>
            </View>
          )}

          {plan.warnings.map((w, i) => (
            <View key={i} style={styles.infoCard}>
              <Text style={styles.infoDesc}>{w}</Text>
            </View>
          ))}

          {plan.isNoOp && (
            <View style={styles.infoCard}>
              <Text style={styles.infoTitle}>No changes needed</Text>
              <Text style={styles.infoDesc}>
                The imported schedule already matches your timetable for this date range.
              </Text>
            </View>
          )}
        </ScrollView>

        <View
          style={[
            styles.footer,
            Platform.OS !== 'ios' && { paddingBottom: Math.max(insets.bottom, Spacing.lg) },
          ]}
        >
          <TouchableOpacity style={styles.cancelBtn} onPress={onCancel}>
            <Text style={styles.cancelBtnText}>Cancel</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.confirmBtn, !plan.canConfirm && styles.confirmBtnDisabled]}
            disabled={!plan.canConfirm}
            onPress={onConfirm}
          >
            <Text style={styles.confirmBtnText}>
              {plan.isNoOp ? 'Done' : 'Confirm & Save'}
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.dark.bg },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: Spacing.lg,
    paddingTop: Spacing['2xl'],
    borderBottomWidth: 1,
    borderBottomColor: Colors.dark.border,
  },
  title: { fontSize: Typography.size.xl, fontWeight: Typography.weight.bold, color: Colors.dark.text },
  subtitle: { fontSize: Typography.size.xs, color: Colors.dark.textSecondary, marginTop: 2 },
  closeBtn: { padding: Spacing.xs },
  scroll: { flex: 1, padding: Spacing.lg },
  summaryGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
    marginBottom: Spacing.md,
  },
  statBox: {
    flex: 1,
    minWidth: '18%',
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    padding: Spacing.sm,
    alignItems: 'center',
  },
  statVal: { fontSize: Typography.size.md, fontWeight: Typography.weight.bold, color: Colors.dark.text },
  statLbl: { fontSize: 10, color: Colors.dark.textMuted, marginTop: 2, textAlign: 'center' },
  errorCard: {
    backgroundColor: Colors.dangerBg,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.danger,
    padding: Spacing.md,
    marginBottom: Spacing.md,
    gap: 6,
  },
  sectionTitle: { fontSize: Typography.size.sm, fontWeight: Typography.weight.bold, color: Colors.danger },
  errorLine: { fontSize: Typography.size.xs, color: Colors.dark.text, lineHeight: 18 },
  switchBtn: {
    marginTop: Spacing.xs,
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.sm,
    padding: Spacing.sm,
    alignItems: 'center',
  },
  switchBtnText: { fontSize: Typography.size.xs, fontWeight: Typography.weight.bold, color: Colors.brand },
  reviewCard: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.warning,
    padding: Spacing.md,
    marginBottom: Spacing.md,
    gap: Spacing.xs,
  },
  reviewTitle: { fontSize: Typography.size.sm, fontWeight: Typography.weight.semibold, color: Colors.dark.text },
  markLine: { fontSize: Typography.size.xs, color: Colors.dark.textSecondary },
  choiceBtn: {
    backgroundColor: Colors.brandWash,
    borderWidth: 1,
    borderColor: Colors.brand,
    borderRadius: BorderRadius.sm,
    padding: Spacing.sm,
  },
  choiceBtnSelected: {
    borderWidth: 2,
    borderColor: Colors.success,
  },
  choiceBtnText: { fontSize: Typography.size.xs, fontWeight: Typography.weight.semibold, color: Colors.brand },
  choiceBtnDanger: {
    backgroundColor: Colors.dangerBg,
    borderWidth: 1,
    borderColor: Colors.danger,
    borderRadius: BorderRadius.sm,
    padding: Spacing.sm,
  },
  choiceBtnDangerText: { fontSize: Typography.size.xs, fontWeight: Typography.weight.semibold, color: Colors.danger },
  choiceBtnSecondary: {
    backgroundColor: Colors.dark.bgElevated,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    borderRadius: BorderRadius.sm,
    padding: Spacing.sm,
  },
  choiceBtnSecondaryText: { fontSize: Typography.size.xs, color: Colors.dark.textSecondary },
  infoCard: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    padding: Spacing.md,
    marginBottom: Spacing.md,
  },
  infoTitle: { fontSize: Typography.size.sm, fontWeight: Typography.weight.semibold, color: Colors.accent },
  infoDesc: { fontSize: Typography.size.xs, color: Colors.dark.textSecondary, marginTop: 4, lineHeight: 18 },
  footer: {
    flexDirection: 'row',
    gap: Spacing.sm,
    padding: Spacing.lg,
    paddingBottom: Spacing['2xl'],
    borderTopWidth: 1,
    borderTopColor: Colors.dark.border,
  },
  cancelBtn: {
    flex: 1,
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    paddingVertical: Spacing.md,
    alignItems: 'center',
  },
  cancelBtnText: { fontSize: Typography.size.base, fontWeight: Typography.weight.semibold, color: Colors.dark.textSecondary },
  confirmBtn: {
    flex: 2,
    backgroundColor: Colors.brand,
    borderRadius: BorderRadius.md,
    paddingVertical: Spacing.md,
    alignItems: 'center',
  },
  confirmBtnDisabled: { opacity: 0.4 },
  confirmBtnText: { fontSize: Typography.size.base, fontWeight: Typography.weight.bold, color: '#FFFFFF' },
});
