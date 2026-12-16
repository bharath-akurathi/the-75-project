/**
 * The 75 Project — Manage Subjects Screen (v3)
 * Subject CRUD, dated manual held/attended edits, expandable per-subject Class Log,
 * and CSV exports (all subjects or individual subject history).
 */

import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  TextInput,
  Alert,
} from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';
import { Spacing, BorderRadius } from '@/theme/spacing';
import {
  getAllSubjects,
  addSubject,
  renameSubject,
  deleteSubject,
  getPreferences,
  getManualAdjustments,
  addManualAdjustment,
  deleteManualAdjustment,
  type AddManualAdjustmentInput,
  type ManualAdjustment,
  type Subject,
} from '@/lib/database/queries';
import {
  MANUAL_ADJUSTMENT_META,
  loadAttendanceReport,
  type ClassAttendanceStatus,
  type SubjectClassEntry,
  type SubjectResult,
} from '@/lib/database/calculations';
import { SubjectEditModal, type ManualAdjustmentPreset } from '@/components/SubjectEditModal';
import { formatDateDisplay, formatTime, parseDate } from '@/utils/dateHelpers';
import { runCsvExportWithFeedback } from '@/utils/exportService';

type HistoryFilter = 'all' | 'attended' | 'absent';

const DEFAULT_VISIBLE_LOGS = 15;

const STATUS_META: Record<
  ClassAttendanceStatus,
  { label: string; bg: string; border: string; text: string }
> = {
  attended: {
    label: 'Attended',
    bg: Colors.present.bg,
    border: Colors.present.border,
    text: Colors.present.text,
  },
  absent: {
    label: 'Absent',
    bg: Colors.absent.bg,
    border: Colors.absent.border,
    text: Colors.absent.text,
  },
  cancelled: {
    label: 'Cancelled',
    bg: Colors.cancelled.bg,
    border: Colors.cancelled.border,
    text: Colors.cancelled.text,
  },
};

function formatSignedOffset(value: number): string {
  return value > 0 ? `+${value}` : `${value}`;
}

interface SubjectHistorySectionProps {
  entries: SubjectClassEntry[];
  hasSemesterStart: boolean;
  manualHeldOffset: number;
  manualAttendedOffset: number;
  filter: HistoryFilter;
  showAll: boolean;
  isExporting: boolean;
  onFilterChange: (filter: HistoryFilter) => void;
  onToggleShowAll: () => void;
  onExportSubject: () => void;
  onDeleteAdjustment: (adjustmentId: string) => void;
}

function SubjectHistorySection({
  entries,
  hasSemesterStart,
  manualHeldOffset,
  manualAttendedOffset,
  filter,
  showAll,
  isExporting,
  onFilterChange,
  onToggleShowAll,
  onExportSubject,
  onDeleteAdjustment,
}: SubjectHistorySectionProps) {
  const classEntries = entries.filter((e) => e.countsAsClassSession !== false);
  const attendedCount = classEntries.filter((e) => e.status === 'attended').length;
  const absentCount = classEntries.filter((e) => e.status === 'absent').length;
  const filtered =
    filter === 'all'
      ? entries
      : classEntries.filter((e) => e.status === filter);
  const visibleEntries = showAll ? filtered : filtered.slice(0, DEFAULT_VISIBLE_LOGS);

  const hasLegacyOffset = manualHeldOffset !== 0 || manualAttendedOffset !== 0;

  return (
    <View style={styles.historyContainer}>
      {!hasSemesterStart && (
        <Text style={styles.historyEmptyText}>
          Set your semester start date in Settings to also include scheduled timetable classes.
        </Text>
      )}

      {hasLegacyOffset && (
        <Text style={styles.manualOffsetNote}>
          Includes legacy undated offset ({formatSignedOffset(manualHeldOffset)} held,{' '}
          {formatSignedOffset(manualAttendedOffset)} attended)
        </Text>
      )}

      {entries.length === 0 ? (
        <View style={styles.emptyHistoryHeader}>
          <Text style={styles.historyEmptyText}>
            No classes or manual edits recorded for this subject yet.
          </Text>
          <TouchableOpacity
            style={styles.subjectExportChip}
            onPress={onExportSubject}
            disabled={isExporting}
            hitSlop={6}
          >
            <Ionicons name="share-outline" size={13} color={Colors.amber} />
            <Text style={styles.subjectExportText}>CSV</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <>
          <View style={styles.filterHeaderRow}>
            <View style={styles.filterRow}>
              {(
                [
                  { key: 'all', label: `All (${entries.length})` },
                  { key: 'attended', label: `Attended (${attendedCount})` },
                  { key: 'absent', label: `Absent (${absentCount})` },
                ] as const
              ).map((tab) => {
                const active = filter === tab.key;
                return (
                  <TouchableOpacity
                    key={tab.key}
                    style={[styles.filterChip, active && styles.filterChipActive]}
                    onPress={() => onFilterChange(tab.key)}
                  >
                    <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>
                      {tab.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <TouchableOpacity
              style={styles.subjectExportChip}
              onPress={onExportSubject}
              disabled={isExporting}
              hitSlop={6}
            >
              <Ionicons name="share-outline" size={13} color={Colors.amber} />
              <Text style={styles.subjectExportText}>CSV</Text>
            </TouchableOpacity>
          </View>

          {filtered.length === 0 ? (
            <Text style={styles.historyEmptyText}>
              No {filter} classes recorded for this subject.
            </Text>
          ) : (
            <View style={styles.historyList}>
              {visibleEntries.map((entry, idx) => {
                const meta = STATUS_META[entry.status];
                const isManual = entry.source === 'manual';
                const dateLabel = formatDateDisplay(parseDate(entry.date));
                const periodPrefix =
                  entry.endPeriodNum && entry.endPeriodNum > entry.periodNum
                    ? `P${entry.periodNum}-${entry.endPeriodNum}`
                    : `P${entry.periodNum}`;
                const periodLabel = isManual
                  ? `${entry.actionLabel ?? 'Manual Adjustment'}${entry.note ? ` · ${entry.note}` : ''}`
                  : entry.source === 'extra'
                    ? `${periodPrefix} · Extra Class`
                    : entry.startTime && entry.endTime
                      ? `${periodPrefix} · ${formatTime(entry.startTime)} - ${formatTime(entry.endTime)}`
                      : entry.endPeriodNum && entry.endPeriodNum > entry.periodNum
                        ? `Periods ${entry.periodNum}-${entry.endPeriodNum}`
                        : `Period ${entry.periodNum}`;
                const badgeLabel =
                  isManual && entry.actionType
                    ? MANUAL_ADJUSTMENT_META[entry.actionType].shortLabel
                    : meta.label;

                return (
                  <View
                    key={`${entry.date}-${entry.periodNum}-${entry.adjustmentId ?? idx}`}
                    style={styles.historyRow}
                  >
                    <View style={styles.historyRowInfo}>
                      <Text style={styles.historyDate}>
                        {entry.dayOfWeek.slice(0, 3)}, {dateLabel}
                      </Text>
                      <Text style={styles.historyPeriod}>{periodLabel}</Text>
                    </View>
                    <View style={styles.historyRowActions}>
                      <View
                        style={[
                          styles.statusBadge,
                          { backgroundColor: meta.bg, borderColor: meta.border },
                        ]}
                      >
                        <Text style={[styles.statusBadgeText, { color: meta.text }]}>
                          {badgeLabel}
                        </Text>
                      </View>
                      {isManual && entry.adjustmentId != null && (
                        <TouchableOpacity
                          onPress={() => onDeleteAdjustment(entry.adjustmentId!)}
                          hitSlop={8}
                        >
                          <Ionicons name="trash-outline" size={14} color={Colors.dark.textMuted} />
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                );
              })}

              {filtered.length > DEFAULT_VISIBLE_LOGS && (
                <TouchableOpacity style={styles.showMoreButton} onPress={onToggleShowAll}>
                  <Text style={styles.showMoreText}>
                    {showAll ? 'Show recent' : `Show all (${filtered.length})`}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          )}
        </>
      )}
    </View>
  );
}

export default function ManageSubjectsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { subjectId } = useLocalSearchParams<{ subjectId?: string }>();
  const db = useSQLiteContext();
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [subjectStats, setSubjectStats] = useState<SubjectResult[]>([]);
  const [subjectHistory, setSubjectHistory] = useState<Record<string, SubjectClassEntry[]>>({});
  const [manualAdjustments, setManualAdjustments] = useState<ManualAdjustment[]>([]);
  const [semesterWindow, setSemesterWindow] = useState<{
    start: string;
    end: string;
    rawEnd: string;
  }>({
    start: '',
    end: '',
    rawEnd: '',
  });
  const [hasSemesterStart, setHasSemesterStart] = useState(false);
  const [expandedSubjectId, setExpandedSubjectId] = useState<string | null>(null);
  const [appliedSubjectId, setAppliedSubjectId] = useState<string | undefined>(undefined);
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');
  const [showAllHistory, setShowAllHistory] = useState(false);

  if (subjectId && subjectId !== appliedSubjectId) {
    setAppliedSubjectId(subjectId);
    setExpandedSubjectId(subjectId);
    setHistoryFilter('all');
    setShowAllHistory(false);
  }

  const [newSubjectName, setNewSubjectName] = useState('');
  const [editModalState, setEditModalState] = useState<{
    subjectId: string;
    initialAction: ManualAdjustmentPreset | null;
  } | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  const loadSubjects = useCallback(async () => {
    const [data, prefs, adjustments, report] = await Promise.all([
      getAllSubjects(db),
      getPreferences(db),
      getManualAdjustments(db),
      loadAttendanceReport(db),
    ]);
    setSubjects(data);
    setManualAdjustments(adjustments);
    setHasSemesterStart(Boolean(prefs.semester_start));
    setSemesterWindow({
      start: report.effectiveStart,
      end: report.effectiveEnd,
      rawEnd: prefs.semester_end,
    });
    setSubjectStats(report.subjectResults);
    setSubjectHistory(report.historyBySubject);
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      loadSubjects();
    }, [loadSubjects])
  );

  const handleAddSubject = async () => {
    const trimmed = newSubjectName.trim();
    if (!trimmed) return;
    const isLab = trimmed.toLowerCase().includes('lab');
    await addSubject(db, trimmed, isLab ? 'lab' : 'theory');
    setNewSubjectName('');
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    await loadSubjects();
  };

  const handleRenameSubject = async (id: string, newName: string) => {
    await renameSubject(db, id, newName);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    await loadSubjects();
  };

  const handleApplyAdjustment = async (input: AddManualAdjustmentInput) => {
    await addManualAdjustment(db, input);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    await loadSubjects();
  };

  const handleDeleteAdjustment = (adjustmentId: string) => {
    const adj = manualAdjustments.find((a) => a.id === adjustmentId);
    if (!adj) return;

    const subject = subjects.find((s) => s.id === adj.subject_id);
    const stat = subjectStats.find((s) => s.subjectId === adj.subject_id);
    const currentHeld = stat ? stat.held : (subject?.manual_held_offset ?? 0);
    const currentAttended = stat ? stat.attended : (subject?.manual_attended_offset ?? 0);
    const isEligibleAdj =
      hasSemesterStart &&
      Boolean(semesterWindow.start) &&
      adj.date >= semesterWindow.start &&
      adj.date <= semesterWindow.end;
    const nextHeld = isEligibleAdj ? currentHeld - adj.held_delta : currentHeld;
    const nextAttended = isEligibleAdj ? currentAttended - adj.attended_delta : currentAttended;

    if (nextHeld < 0 || nextAttended < 0 || nextAttended > nextHeld) {
      Alert.alert(
        'Cannot Remove Adjustment',
        'Removing this entry would leave attended or held counts in an invalid state.'
      );
      return;
    }

    Alert.alert(
      'Remove Dated Adjustment',
      `Remove the manual adjustment recorded on ${formatDateDisplay(parseDate(adj.date))}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            await deleteManualAdjustment(db, adjustmentId);
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            await loadSubjects();
          },
        },
      ]
    );
  };

  const openEditModal = (id: string, initialAction: ManualAdjustmentPreset | null) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setEditModalState({ subjectId: id, initialAction });
  };

  const handleDeleteSubject = (id: string, name: string) => {
    Alert.alert(
      'Delete Subject',
      `Remove "${name}" and all of its attendance records and timetable slots?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            await deleteSubject(db, id);
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            await loadSubjects();
          },
        },
      ]
    );
  };

  const handleExportCsv = async (kind: 'subjects' | 'subject', targetSubjectId?: string) => {
    if (isExporting) return;
    setIsExporting(true);
    try {
      await runCsvExportWithFeedback(db, kind, targetSubjectId);
    } finally {
      setIsExporting(false);
    }
  };

  const modalSubject = editModalState
    ? subjects.find((s) => s.id === editModalState.subjectId) ?? null
    : null;
  const modalStat = modalSubject
    ? subjectStats.find((s) => s.subjectId === modalSubject.id)
    : undefined;
  const modalHeld = modalStat ? modalStat.held : (modalSubject?.manual_held_offset ?? 0);
  const modalAttended = modalStat
    ? modalStat.attended
    : (modalSubject?.manual_attended_offset ?? 0);
  const modalAdjustments = modalSubject
    ? manualAdjustments.filter((a) => a.subject_id === modalSubject.id)
    : [];

  return (
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 20) + Spacing.sm }]}>
        <View style={styles.headerLeft}>
          <TouchableOpacity onPress={() => router.back()} style={styles.backButton}>
            <Ionicons name="arrow-back" size={24} color={Colors.dark.text} />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Manage Subjects</Text>
        </View>
        <TouchableOpacity
          onPress={() => handleExportCsv('subjects')}
          style={styles.exportHeaderButton}
          disabled={isExporting}
          hitSlop={8}
        >
          <Ionicons name="share-outline" size={18} color={Colors.amber} />
          <Text style={styles.exportHeaderText}>{isExporting ? 'Exporting...' : 'CSV'}</Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        style={styles.content}
        contentContainerStyle={[
          styles.contentInner,
          { paddingBottom: Spacing['3xl'] + insets.bottom },
        ]}
      >
        <Text style={styles.description}>
          Tweak held/attended counts or expand a subject below to view which classes you attended by day.
        </Text>

        <View style={styles.addSubjectRow}>
          <TextInput
            style={styles.addSubjectInput}
            value={newSubjectName}
            onChangeText={setNewSubjectName}
            placeholder="New subject name"
            placeholderTextColor={Colors.dark.textMuted}
            onSubmitEditing={handleAddSubject}
          />
          <TouchableOpacity style={styles.addSubjectButton} onPress={handleAddSubject}>
            <Ionicons name="add" size={20} color="#fff" />
          </TouchableOpacity>
        </View>

        <Text style={styles.sectionTitle}>Subjects ({subjects.length})</Text>
        {subjects.map((subject) => {
          const stat = subjectStats.find((s) => s.subjectId === subject.id);
          const displayHeld = stat ? stat.held : subject.manual_held_offset;
          const displayAttended = stat ? stat.attended : subject.manual_attended_offset;
          const entries = subjectHistory[subject.id] ?? [];
          const classEntries = entries.filter((e) => e.countsAsClassSession !== false);
          const attendedLogCount = classEntries.filter((e) => e.status === 'attended').length;
          const absentLogCount = classEntries.filter((e) => e.status === 'absent').length;
          const isExpanded = expandedSubjectId === subject.id;
          const historySummary =
            entries.length === 0
              ? 'No logs yet'
              : `${attendedLogCount} attended · ${absentLogCount} absent`;

          return (
            <View key={subject.id} style={styles.subjectCard}>
              <View style={styles.subjectRow}>
                <Text style={styles.subjectName} numberOfLines={1}>
                  {subject.name}
                </Text>
                <View style={styles.subjectActions}>
                  <TouchableOpacity onPress={() => openEditModal(subject.id, null)} hitSlop={8}>
                    <Ionicons name="pencil" size={16} color={Colors.amber} />
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => handleDeleteSubject(subject.id, subject.name)}
                    hitSlop={8}
                  >
                    <Ionicons name="trash-outline" size={16} color={Colors.rose} />
                  </TouchableOpacity>
                </View>
              </View>

              <View style={styles.manualAdjustments}>
                <View style={styles.manualStat}>
                  <Text style={styles.manualStatLabel}>Held:</Text>
                  <TouchableOpacity
                    onPress={() => openEditModal(subject.id, 'remove_held')}
                    hitSlop={8}
                  >
                    <Ionicons name="remove-circle-outline" size={20} color={Colors.dark.textMuted} />
                  </TouchableOpacity>
                  <Text style={styles.manualStatValue}>{displayHeld}</Text>
                  <TouchableOpacity
                    onPress={() => openEditModal(subject.id, 'add_held')}
                    hitSlop={8}
                  >
                    <Ionicons name="add-circle-outline" size={20} color={Colors.dark.textMuted} />
                  </TouchableOpacity>
                </View>
                <View style={styles.manualStat}>
                  <Text style={styles.manualStatLabel}>Attended:</Text>
                  <TouchableOpacity
                    onPress={() => openEditModal(subject.id, 'remove_attended')}
                    hitSlop={8}
                  >
                    <Ionicons name="remove-circle-outline" size={20} color={Colors.dark.textMuted} />
                  </TouchableOpacity>
                  <Text style={styles.manualStatValue}>{displayAttended}</Text>
                  <TouchableOpacity
                    onPress={() => openEditModal(subject.id, 'add_attended')}
                    hitSlop={8}
                  >
                    <Ionicons name="add-circle-outline" size={20} color={Colors.dark.textMuted} />
                  </TouchableOpacity>
                </View>
              </View>

              <TouchableOpacity
                style={styles.historyToggle}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  if (isExpanded) {
                    setExpandedSubjectId(null);
                  } else {
                    setExpandedSubjectId(subject.id);
                    setHistoryFilter('all');
                    setShowAllHistory(false);
                  }
                }}
              >
                <View style={styles.historyToggleLeft}>
                  <Ionicons name="calendar-outline" size={14} color={Colors.amber} />
                  <Text style={styles.historyToggleLabel}>Class Log</Text>
                </View>
                <View style={styles.historyToggleRight}>
                  <Text style={styles.historyToggleSummary}>{historySummary}</Text>
                  <Ionicons
                    name={isExpanded ? 'chevron-up' : 'chevron-down'}
                    size={16}
                    color={Colors.dark.textMuted}
                  />
                </View>
              </TouchableOpacity>

              {isExpanded && (
                <SubjectHistorySection
                  entries={entries}
                  hasSemesterStart={hasSemesterStart}
                  manualHeldOffset={subject.manual_held_offset}
                  manualAttendedOffset={subject.manual_attended_offset}
                  filter={historyFilter}
                  showAll={showAllHistory}
                  isExporting={isExporting}
                  onFilterChange={(next) => {
                    setHistoryFilter(next);
                    setShowAllHistory(false);
                  }}
                  onToggleShowAll={() => setShowAllHistory((prev) => !prev)}
                  onExportSubject={() => handleExportCsv('subject', subject.id)}
                  onDeleteAdjustment={handleDeleteAdjustment}
                />
              )}
            </View>
          );
        })}
      </ScrollView>

      <SubjectEditModal
        visible={editModalState !== null && modalSubject !== null}
        subject={modalSubject}
        displayHeld={modalHeld}
        displayAttended={modalAttended}
        adjustments={modalAdjustments}
        semesterStart={semesterWindow.start}
        semesterEnd={semesterWindow.rawEnd}
        initialAction={editModalState?.initialAction ?? null}
        onClose={() => setEditModalState(null)}
        onRename={handleRenameSubject}
        onApplyAdjustment={handleApplyAdjustment}
        onDeleteAdjustment={async (adjustmentId) => handleDeleteAdjustment(adjustmentId)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.dark.bg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: Spacing.base,
    paddingHorizontal: Spacing.xl,
    backgroundColor: Colors.dark.bgElevated,
    borderBottomWidth: 1,
    borderBottomColor: Colors.dark.border,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  exportHeaderButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 6,
    paddingHorizontal: Spacing.sm,
    borderRadius: BorderRadius.sm,
    borderWidth: 1,
    borderColor: Colors.amber,
    backgroundColor: 'rgba(245, 158, 11, 0.1)',
  },
  exportHeaderText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.semibold,
    color: Colors.amber,
  },
  backButton: {
    marginRight: Spacing.md,
  },
  headerTitle: {
    fontSize: Typography.size.lg,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.text,
  },
  content: {
    flex: 1,
  },
  contentInner: {
    padding: Spacing.xl,
    paddingBottom: Spacing['4xl'],
  },
  description: {
    fontSize: Typography.size.base,
    color: Colors.dark.textMuted,
    lineHeight: 22,
    marginBottom: Spacing.xl,
  },
  sectionTitle: {
    fontSize: Typography.size.md,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
    marginBottom: Spacing.base,
    letterSpacing: Typography.letterSpacing.wide,
  },
  addSubjectRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
    marginBottom: Spacing.xl,
  },
  addSubjectInput: {
    flex: 1,
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    paddingVertical: Spacing.md,
    paddingHorizontal: Spacing.base,
    fontSize: Typography.size.base,
    color: Colors.dark.text,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  addSubjectButton: {
    width: 44,
    height: 44,
    borderRadius: BorderRadius.md,
    backgroundColor: Colors.amber,
    alignItems: 'center',
    justifyContent: 'center',
  },
  subjectCard: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    paddingHorizontal: Spacing.base,
    paddingVertical: Spacing.md,
    marginBottom: Spacing.sm,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  subjectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  subjectName: {
    fontSize: Typography.size.base,
    color: Colors.dark.text,
    flex: 1,
  },
  subjectActions: {
    flexDirection: 'row',
    gap: Spacing.base,
    alignItems: 'center',
  },
  manualAdjustments: {
    flexDirection: 'row',
    gap: Spacing.md,
    marginTop: 8,
  },
  manualStat: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  manualStatLabel: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
  },
  manualStatValue: {
    fontSize: Typography.size.sm,
    color: Colors.dark.text,
    fontWeight: Typography.weight.semibold,
    minWidth: 20,
    textAlign: 'center',
  },
  historyToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: Spacing.md,
    paddingTop: Spacing.sm,
    borderTopWidth: 1,
    borderTopColor: Colors.dark.border,
  },
  historyToggleLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  historyToggleLabel: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.textSecondary,
  },
  historyToggleRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  historyToggleSummary: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
  },
  historyContainer: {
    marginTop: Spacing.sm,
    paddingTop: Spacing.sm,
    borderTopWidth: 1,
    borderTopColor: Colors.dark.borderLight,
    gap: Spacing.sm,
  },
  manualOffsetNote: {
    fontSize: Typography.size.xs,
    color: Colors.amber,
  },
  historyEmptyText: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
    fontStyle: 'italic',
    paddingVertical: Spacing.xs,
  },
  emptyHistoryHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  filterHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.xs,
  },
  filterRow: {
    flexDirection: 'row',
    gap: Spacing.xs,
    flexWrap: 'wrap',
    flex: 1,
  },
  subjectExportChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingVertical: 4,
    paddingHorizontal: Spacing.sm,
    borderRadius: BorderRadius.sm,
    borderWidth: 1,
    borderColor: Colors.amber,
    backgroundColor: 'rgba(245, 158, 11, 0.1)',
  },
  subjectExportText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.semibold,
    color: Colors.amber,
  },
  filterChip: {
    paddingVertical: 4,
    paddingHorizontal: Spacing.sm,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.dark.bgElevated,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  filterChipActive: {
    backgroundColor: Colors.rose,
    borderColor: Colors.rose,
  },
  filterChipText: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textSecondary,
  },
  filterChipTextActive: {
    color: '#fff',
    fontWeight: Typography.weight.semibold,
  },
  historyList: {
    gap: 6,
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: Colors.dark.bgElevated,
    borderRadius: BorderRadius.sm,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.md,
  },
  historyRowInfo: {
    flex: 1,
    marginRight: Spacing.sm,
  },
  historyRowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  historyDate: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
  },
  historyPeriod: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
    marginTop: 1,
  },
  statusBadge: {
    borderRadius: BorderRadius.sm,
    borderWidth: 1,
    paddingVertical: 3,
    paddingHorizontal: Spacing.sm,
  },
  statusBadgeText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.semibold,
  },
  showMoreButton: {
    alignItems: 'center',
    paddingVertical: Spacing.xs,
  },
  showMoreText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.medium,
    color: Colors.amber,
  },
});
