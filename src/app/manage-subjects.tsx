import React, { useState, useCallback, useEffect } from 'react';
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
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';
import { Spacing, BorderRadius } from '@/theme/spacing';
import { getAllSubjects, addSubject, renameSubject, deleteSubject, updateSubjectOffsets, getPreferences, type Subject } from '@/database/queries';
import {
  calculatePerSubject,
  getSubjectAttendanceHistory,
  type ClassAttendanceStatus,
  type SubjectClassEntry,
  type SubjectResult,
} from '@/database/calculations';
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
}

/**
 * Renders the inline day-by-day class attendance log inside a subject card.
 */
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
}: SubjectHistorySectionProps) {
  if (!hasSemesterStart) {
    return (
      <View style={styles.historyContainer}>
        <Text style={styles.historyEmptyText}>
          Set your semester start date in Settings to see daily class history.
        </Text>
      </View>
    );
  }

  const attendedCount = entries.filter((e) => e.status === 'attended').length;
  const absentCount = entries.filter((e) => e.status === 'absent').length;
  const filtered = filter === 'all' ? entries : entries.filter((e) => e.status === filter);
  const visibleEntries = showAll ? filtered : filtered.slice(0, DEFAULT_VISIBLE_LOGS);
  const hasManualOffset = manualHeldOffset !== 0 || manualAttendedOffset !== 0;

  return (
    <View style={styles.historyContainer}>
      {hasManualOffset && (
        <Text style={styles.manualOffsetNote}>
          Includes manual adjustment ({formatSignedOffset(manualHeldOffset)} held,{' '}
          {formatSignedOffset(manualAttendedOffset)} attended)
        </Text>
      )}

      {entries.length === 0 ? (
        <Text style={styles.historyEmptyText}>
          No scheduled classes found for this subject yet.
        </Text>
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
                const dateLabel = formatDateDisplay(parseDate(entry.date));
                const periodLabel =
                  entry.startTime && entry.endTime
                    ? `P${entry.periodNum} · ${formatTime(entry.startTime)} - ${formatTime(entry.endTime)}`
                    : `Period ${entry.periodNum}`;

                return (
                  <View key={`${entry.date}-${entry.periodNum}-${idx}`} style={styles.historyRow}>
                    <View style={styles.historyRowInfo}>
                      <Text style={styles.historyDate}>{dateLabel}</Text>
                      <Text style={styles.historyPeriod}>{periodLabel}</Text>
                    </View>
                    <View
                      style={[
                        styles.statusBadge,
                        { backgroundColor: meta.bg, borderColor: meta.border },
                      ]}
                    >
                      <Text style={[styles.statusBadgeText, { color: meta.text }]}>
                        {meta.label}
                      </Text>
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
  const [subjectHistory, setSubjectHistory] = useState<Record<number, SubjectClassEntry[]>>({});
  const [hasSemesterStart, setHasSemesterStart] = useState(false);
  const [expandedSubjectId, setExpandedSubjectId] = useState<number | null>(null);
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');
  const [showAllHistory, setShowAllHistory] = useState(false);

  useEffect(() => {
    if (!subjectId) return;
    const parsedId = Number(subjectId);
    if (Number.isFinite(parsedId) && parsedId > 0) {
      setExpandedSubjectId(parsedId);
      setHistoryFilter('all');
      setShowAllHistory(false);
    }
  }, [subjectId]);

  const [newSubjectName, setNewSubjectName] = useState('');
  const [editingSubjectId, setEditingSubjectId] = useState<number | null>(null);
  const [editingSubjectName, setEditingSubjectName] = useState('');
  const [isExporting, setIsExporting] = useState(false);

  const loadSubjects = useCallback(async () => {
    const [data, prefs] = await Promise.all([getAllSubjects(db), getPreferences(db)]);
    setSubjects(data);
    setHasSemesterStart(Boolean(prefs.semester_start));

    if (prefs.semester_start) {
      const [stats, history] = await Promise.all([
        calculatePerSubject(db, prefs.semester_start),
        getSubjectAttendanceHistory(db, prefs.semester_start),
      ]);
      setSubjectStats(stats);
      setSubjectHistory(history);
    } else {
      setSubjectStats([]);
      setSubjectHistory({});
    }
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      loadSubjects();
    }, [loadSubjects])
  );

  const handleAddSubject = async () => {
    if (!newSubjectName.trim()) return;
    await addSubject(db, newSubjectName.trim());
    setNewSubjectName('');
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    await loadSubjects();
  };

  const handleRenameSubject = async (id: number) => {
    if (!editingSubjectName.trim()) return;
    await renameSubject(db, id, editingSubjectName.trim());
    setEditingSubjectId(null);
    setEditingSubjectName('');
    await loadSubjects();
  };

  const handleDeleteSubject = (id: number, name: string) => {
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

  const handleManualOffset = async (subjectId: number, heldChange: number, attendedChange: number) => {
    const subject = subjects.find(s => s.id === subjectId);
    const stat = subjectStats.find(s => s.subjectId === subjectId);
    if (!subject) return;

    const currentTotalHeld = stat ? stat.held : subject.manual_held_offset;
    const currentTotalAttended = stat ? stat.attended : subject.manual_attended_offset;

    let finalAttendedChange = attendedChange;

    // If decreasing held, automatically decrease attended as well (if > 0)
    if (heldChange < 0 && attendedChange === 0 && currentTotalAttended > 0) {
      finalAttendedChange = -1;
    }

    const proposedTotalHeld = currentTotalHeld + heldChange;
    const proposedTotalAttended = currentTotalAttended + finalAttendedChange;

    // Prevent negative totals
    if (proposedTotalHeld < 0 || proposedTotalAttended < 0) return;

    // Prevent attended > held
    if (proposedTotalAttended > proposedTotalHeld) return;

    const newHeld = subject.manual_held_offset + heldChange;
    const newAttended = subject.manual_attended_offset + finalAttendedChange;

    await updateSubjectOffsets(db, subjectId, newHeld, newAttended);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    await loadSubjects();
  };

  const handleExportCsv = async (kind: 'subjects' | 'subject', subjectId?: number) => {
    if (isExporting) return;
    setIsExporting(true);
    try {
      await runCsvExportWithFeedback(db, kind, subjectId);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <View style={styles.container}>
      {/* Header */}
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

        {/* Add Subject */}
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

        {/* Subjects List */}
        <Text style={styles.sectionTitle}>Subjects ({subjects.length})</Text>
        {subjects.map((subject) => {
          const stat = subjectStats.find(s => s.subjectId === subject.id);
          const displayHeld = stat ? stat.held : subject.manual_held_offset;
          const displayAttended = stat ? stat.attended : subject.manual_attended_offset;
          const entries = subjectHistory[subject.id] ?? [];
          const attendedLogCount = entries.filter(e => e.status === 'attended').length;
          const absentLogCount = entries.filter(e => e.status === 'absent').length;
          const isExpanded = expandedSubjectId === subject.id;

          const historySummary = !hasSemesterStart
            ? 'Set semester start'
            : entries.length === 0
              ? 'No scheduled classes'
              : absentLogCount > 0
                ? `${attendedLogCount} attended · ${absentLogCount} absent`
                : `${attendedLogCount} attended`;

          return (
          <View key={subject.id} style={styles.subjectCard}>
            {editingSubjectId === subject.id ? (
              <View style={styles.editRow}>
                <TextInput
                  style={styles.editInput}
                  value={editingSubjectName}
                  onChangeText={setEditingSubjectName}
                  autoFocus
                  onSubmitEditing={() => handleRenameSubject(subject.id)}
                />
                <TouchableOpacity onPress={() => handleRenameSubject(subject.id)}>
                  <Ionicons name="checkmark-circle" size={24} color={Colors.success} />
                </TouchableOpacity>
                <TouchableOpacity onPress={() => setEditingSubjectId(null)}>
                  <Ionicons name="close-circle" size={24} color={Colors.dark.textMuted} />
                </TouchableOpacity>
              </View>
            ) : (
              <>
                <View style={styles.subjectRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.subjectName} numberOfLines={1}>{subject.name}</Text>

                    {/* Manual adjustments */}
                    <View style={styles.manualAdjustments}>
                      <View style={styles.manualStat}>
                        <Text style={styles.manualStatLabel}>Held:</Text>
                        <TouchableOpacity onPress={() => handleManualOffset(subject.id, -1, 0)} hitSlop={8}>
                          <Ionicons name="remove-circle-outline" size={20} color={Colors.dark.textMuted} />
                        </TouchableOpacity>
                        <Text style={styles.manualStatValue}>{displayHeld}</Text>
                        <TouchableOpacity onPress={() => handleManualOffset(subject.id, 1, 0)} hitSlop={8}>
                          <Ionicons name="add-circle-outline" size={20} color={Colors.dark.textMuted} />
                        </TouchableOpacity>
                      </View>
                      <View style={styles.manualStat}>
                        <Text style={styles.manualStatLabel}>Attended:</Text>
                        <TouchableOpacity onPress={() => handleManualOffset(subject.id, 0, -1)} hitSlop={8}>
                          <Ionicons name="remove-circle-outline" size={20} color={Colors.dark.textMuted} />
                        </TouchableOpacity>
                        <Text style={styles.manualStatValue}>{displayAttended}</Text>
                        <TouchableOpacity onPress={() => handleManualOffset(subject.id, 0, 1)} hitSlop={8}>
                          <Ionicons name="add-circle-outline" size={20} color={Colors.dark.textMuted} />
                        </TouchableOpacity>
                      </View>
                    </View>
                  </View>

                  <View style={styles.subjectActions}>
                    <TouchableOpacity
                      onPress={() => {
                        setEditingSubjectId(subject.id);
                        setEditingSubjectName(subject.name);
                      }}
                      hitSlop={8}
                    >
                      <Ionicons name="pencil-outline" size={16} color={Colors.dark.textMuted} />
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => handleDeleteSubject(subject.id, subject.name)}
                      hitSlop={8}
                    >
                      <Ionicons name="trash-outline" size={16} color={Colors.dark.textMuted} />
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
                  />
                )}
              </>
            )}
          </View>
        );
        })}
      </ScrollView>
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
  editRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  editInput: {
    flex: 1,
    fontSize: Typography.size.base,
    color: Colors.dark.text,
    backgroundColor: Colors.dark.bgElevated,
    borderRadius: BorderRadius.sm,
    paddingVertical: 4,
    paddingHorizontal: Spacing.sm,
  },
  manualAdjustments: {
    flexDirection: 'row',
    gap: Spacing.md,
    marginTop: 4,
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
    paddingVertical: Spacing.xs + 2,
    paddingHorizontal: Spacing.sm,
  },
  historyRowInfo: {
    flex: 1,
    marginRight: Spacing.sm,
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
    paddingVertical: 2,
    paddingHorizontal: Spacing.sm,
    borderRadius: BorderRadius.sm,
    borderWidth: 1,
  },
  statusBadgeText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.semibold,
  },
  showMoreButton: {
    alignItems: 'center',
    paddingVertical: Spacing.xs + 2,
  },
  showMoreText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.semibold,
    color: Colors.amber,
  },
});
