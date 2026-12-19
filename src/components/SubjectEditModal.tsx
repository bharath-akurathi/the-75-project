/**
 * The 75 Project — Subject Edit & Dated Adjustment Modal
 * Allows renaming a subject, adding/removing held or attended classes with an explicit date,
 * and reviewing or undoing previous dated manual adjustments.
 */

import React, { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MANUAL_ADJUSTMENT_META } from '@/database/calculations';
import type {
  AddManualAdjustmentInput,
  ManualAdjustment,
  ManualAdjustmentActionType,
  Subject,
} from '@/database/queries';
import { Colors } from '@/theme/colors';
import { BorderRadius, Spacing } from '@/theme/spacing';
import { Typography } from '@/theme/typography';
import {
  formatDate,
  formatDateDisplay,
  getDayOfWeek,
  getEffectiveEndDateStr,
  parseDate,
} from '@/utils/dateHelpers';

export type ManualAdjustmentPreset =
  | 'add_held'
  | 'remove_held'
  | 'add_attended'
  | 'remove_attended';

type HeldOutcomeChoice = 'attended' | 'absent';

interface AdjustmentSpec {
  actionType: ManualAdjustmentActionType;
  heldDelta: number;
  attendedDelta: number;
  nextHeld: number;
  nextAttended: number;
  valid: boolean;
  validationMessage: string | null;
}

const PRESET_OPTIONS: Array<{
  key: ManualAdjustmentPreset;
  label: string;
  sublabel: string;
  icon: keyof typeof Ionicons.glyphMap;
  accentColor: string;
}> = [
  {
    key: 'add_held',
    label: 'Add Held',
    sublabel: '+1 class held',
    icon: 'add-circle-outline',
    accentColor: Colors.amber,
  },
  {
    key: 'remove_held',
    label: 'Remove Held',
    sublabel: '-1 class held',
    icon: 'remove-circle-outline',
    accentColor: Colors.brand,
  },
  {
    key: 'add_attended',
    label: 'Add Attended',
    sublabel: '+1 attended',
    icon: 'checkmark-circle-outline',
    accentColor: Colors.success,
  },
  {
    key: 'remove_attended',
    label: 'Remove Attended',
    sublabel: '-1 attended',
    icon: 'close-circle-outline',
    accentColor: Colors.absent.text,
  },
];

function computeAdjustmentSpec(
  preset: ManualAdjustmentPreset,
  heldOutcome: HeldOutcomeChoice,
  displayHeld: number,
  displayAttended: number
): AdjustmentSpec {
  let heldDelta = 0;
  let attendedDelta = 0;
  let actionType: ManualAdjustmentActionType = 'add_held_attended';

  if (preset === 'add_held') {
    heldDelta = 1;
    attendedDelta = heldOutcome === 'attended' ? 1 : 0;
    actionType = heldOutcome === 'attended' ? 'add_held_attended' : 'add_held_absent';
  } else if (preset === 'remove_held') {
    heldDelta = -1;
    attendedDelta = heldOutcome === 'attended' ? -1 : 0;
    actionType = heldOutcome === 'attended' ? 'remove_held_attended' : 'remove_held_absent';
  } else if (preset === 'add_attended') {
    heldDelta = 0;
    attendedDelta = 1;
    actionType = 'add_attended';
  } else {
    heldDelta = 0;
    attendedDelta = -1;
    actionType = 'remove_attended';
  }

  const nextHeld = displayHeld + heldDelta;
  const nextAttended = displayAttended + attendedDelta;

  let validationMessage: string | null = null;
  if (nextHeld < 0) {
    validationMessage = 'Held classes cannot go below 0.';
  } else if (nextAttended < 0) {
    validationMessage = 'Attended classes cannot go below 0.';
  } else if (nextAttended > nextHeld) {
    validationMessage =
      preset === 'remove_held' && heldOutcome === 'absent'
        ? 'No absent classes left to remove; choose "Was Attended" instead.'
        : 'Attended classes cannot exceed held classes.';
  }

  return {
    actionType,
    heldDelta,
    attendedDelta,
    nextHeld,
    nextAttended,
    valid: validationMessage === null,
    validationMessage,
  };
}

function getYesterdayDate(): Date {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return d;
}

interface SubjectEditModalProps {
  visible: boolean;
  subject: Subject | null;
  displayHeld: number;
  displayAttended: number;
  adjustments: ManualAdjustment[];
  semesterStart?: string;
  semesterEnd?: string;
  initialAction?: ManualAdjustmentPreset | null;
  onClose: () => void;
  onRename: (subjectId: number, newName: string) => Promise<void>;
  onApplyAdjustment: (input: AddManualAdjustmentInput) => Promise<void>;
  onDeleteAdjustment: (adjustmentId: number) => Promise<void>;
}

/**
 * Modal for renaming a subject, applying date-stamped held/attended class adjustments,
 * and viewing or removing recorded manual adjustments.
 */
export function SubjectEditModal({
  visible,
  subject,
  displayHeld,
  displayAttended,
  adjustments,
  semesterStart = '',
  semesterEnd = '',
  initialAction = null,
  onClose,
  onRename,
  onApplyAdjustment,
  onDeleteAdjustment,
}: SubjectEditModalProps) {
  const insets = useSafeAreaInsets();
  const [nameInput, setNameInput] = useState('');
  const [selectedPreset, setSelectedPreset] = useState<ManualAdjustmentPreset | null>(null);
  const [heldOutcome, setHeldOutcome] = useState<HeldOutcomeChoice>('attended');
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [note, setNote] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [savingAdjustment, setSavingAdjustment] = useState(false);

  useEffect(() => {
    if (!visible || !subject) return;
    setNameInput(subject.name);
    setSelectedPreset(initialAction ?? null);
    setSelectedDate(new Date());
    setShowDatePicker(false);
    setNote('');

    // Auto-select a valid default outcome when removing a held class
    if (initialAction === 'remove_held' && displayAttended === 0 && displayHeld > 0) {
      setHeldOutcome('absent');
    } else {
      setHeldOutcome('attended');
    }
  }, [visible, subject, initialAction, displayAttended, displayHeld]);

  if (!subject) return null;

  const trimmedName = nameInput.trim();
  const canSaveName = trimmedName.length > 0 && trimmedName !== subject.name && !savingName;

  const todayStr = formatDate(new Date());
  const yesterdayStr = formatDate(getYesterdayDate());
  const selectedDateStr = formatDate(selectedDate);

  const missedCount = displayHeld - displayAttended;
  const spec = selectedPreset
    ? computeAdjustmentSpec(selectedPreset, heldOutcome, displayHeld, displayAttended)
    : null;

  const handleSelectPreset = (preset: ManualAdjustmentPreset) => {
    setSelectedPreset(preset);
    if (preset === 'remove_held' && displayAttended === 0 && displayHeld > 0) {
      setHeldOutcome('absent');
    } else {
      setHeldOutcome('attended');
    }
  };

  const handleSaveName = async () => {
    if (!canSaveName) return;
    setSavingName(true);
    try {
      await onRename(subject.id, trimmedName);
    } finally {
      setSavingName(false);
    }
  };

  const handleConfirmAdjustment = async () => {
    if (!selectedPreset || !spec || !spec.valid || savingAdjustment) return;
    setSavingAdjustment(true);
    try {
      await onApplyAdjustment({
        subjectId: subject.id,
        date: selectedDateStr,
        heldDelta: spec.heldDelta,
        attendedDelta: spec.attendedDelta,
        actionType: spec.actionType,
        note: note.trim() || undefined,
      });
      setNote('');
      if (initialAction) {
        onClose();
      } else {
        setSelectedPreset(null);
      }
    } finally {
      setSavingAdjustment(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {/* Header */}
        <View
          style={[
            styles.header,
            Platform.OS !== 'ios' && { paddingTop: Math.max(insets.top, Spacing['2xl']) },
          ]}
        >
          <View style={styles.headerTitleWrap}>
            <Text style={styles.title} numberOfLines={1}>
              {subject.name}
            </Text>
            <Text style={styles.subtitle}>
              Held: {displayHeld} · Attended: {displayAttended}
            </Text>
          </View>
          <TouchableOpacity onPress={onClose} style={styles.closeButton} hitSlop={8}>
            <Ionicons name="close" size={24} color={Colors.dark.text} />
          </TouchableOpacity>
        </View>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[
            styles.scrollContent,
            { paddingBottom: Math.max(insets.bottom, Spacing.xl) + Spacing.xl },
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Rename Subject */}
          <Text style={styles.sectionLabel}>SUBJECT NAME</Text>
          <View style={styles.renameRow}>
            <TextInput
              style={styles.textInput}
              value={nameInput}
              onChangeText={setNameInput}
              placeholder="Subject name"
              placeholderTextColor={Colors.dark.textMuted}
              returnKeyType="done"
              onSubmitEditing={handleSaveName}
            />
            <TouchableOpacity
              style={[styles.saveNameButton, !canSaveName && styles.buttonDisabled]}
              onPress={handleSaveName}
              disabled={!canSaveName}
            >
              <Text style={styles.saveNameText}>{savingName ? 'Saving...' : 'Rename'}</Text>
            </TouchableOpacity>
          </View>

          {/* Select Adjustment Action */}
          <Text style={[styles.sectionLabel, { marginTop: Spacing.xl }]}>
            ADJUST HELD / ATTENDED CLASSES
          </Text>
          <View style={styles.presetGrid}>
            {PRESET_OPTIONS.map((option) => {
              const active = selectedPreset === option.key;
              return (
                <TouchableOpacity
                  key={option.key}
                  style={[
                    styles.presetCard,
                    active && { borderColor: option.accentColor, backgroundColor: 'rgba(245, 158, 11, 0.08)' },
                  ]}
                  onPress={() => handleSelectPreset(option.key)}
                  activeOpacity={0.75}
                >
                  <Ionicons name={option.icon} size={18} color={option.accentColor} />
                  <View style={styles.presetTextWrap}>
                    <Text style={styles.presetLabel}>{option.label}</Text>
                    <Text style={styles.presetSublabel}>{option.sublabel}</Text>
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* Date & Outcome Panel */}
          {selectedPreset && spec && (
            <View style={styles.adjustmentCard}>
              <Text style={styles.questionTitle}>On which date was this done?</Text>

              <View style={styles.quickDateRow}>
                <TouchableOpacity
                  style={[
                    styles.quickDateChip,
                    selectedDateStr === todayStr && styles.quickDateChipActive,
                  ]}
                  onPress={() => {
                    setSelectedDate(new Date());
                    setShowDatePicker(false);
                  }}
                >
                  <Text
                    style={[
                      styles.quickDateText,
                      selectedDateStr === todayStr && styles.quickDateTextActive,
                    ]}
                  >
                    Today
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.quickDateChip,
                    selectedDateStr === yesterdayStr && styles.quickDateChipActive,
                  ]}
                  onPress={() => {
                    setSelectedDate(getYesterdayDate());
                    setShowDatePicker(false);
                  }}
                >
                  <Text
                    style={[
                      styles.quickDateText,
                      selectedDateStr === yesterdayStr && styles.quickDateTextActive,
                    ]}
                  >
                    Yesterday
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.datePickerButton}
                  onPress={() => setShowDatePicker((prev) => !prev)}
                >
                  <Ionicons name="calendar-outline" size={16} color={Colors.amber} />
                  <Text style={styles.datePickerText}>
                    {formatDateDisplay(selectedDate)}, {selectedDate.getFullYear()}
                  </Text>
                  <Ionicons
                    name={showDatePicker ? 'chevron-up' : 'chevron-down'}
                    size={14}
                    color={Colors.dark.textMuted}
                  />
                </TouchableOpacity>
              </View>

              {showDatePicker && (
                <View style={styles.pickerContainer}>
                  <DateTimePicker
                    value={selectedDate}
                    mode="date"
                    display={Platform.OS === 'ios' ? 'spinner' : 'default'}
                    maximumDate={new Date()}
                    themeVariant="dark"
                    onValueChange={(_event, date) => {
                      if (Platform.OS === 'android') setShowDatePicker(false);
                      if (date) setSelectedDate(date);
                    }}
                    onDismiss={() => {
                      if (Platform.OS === 'android') setShowDatePicker(false);
                    }}
                  />
                </View>
              )}

              {/* Attended vs Absent choice when adding or removing a Held class */}
              {(selectedPreset === 'add_held' || selectedPreset === 'remove_held') && (
                <View style={styles.outcomeSection}>
                  <Text style={styles.outcomePrompt}>
                    {selectedPreset === 'add_held'
                      ? 'Were you present for this held class?'
                      : 'How was that class counted before removal?'}
                  </Text>
                  <View style={styles.outcomeRow}>
                    {(
                      [
                        {
                          key: 'attended',
                          label:
                            selectedPreset === 'add_held'
                              ? 'Attended (+1 Held, +1 Attended)'
                              : 'Was Attended (-1 Held, -1 Attended)',
                          disabled: selectedPreset === 'remove_held' && displayAttended <= 0,
                        },
                        {
                          key: 'absent',
                          label:
                            selectedPreset === 'add_held'
                              ? 'Absent (+1 Held, +0 Attended)'
                              : 'Was Absent (-1 Held, +0 Attended)',
                          disabled: selectedPreset === 'remove_held' && missedCount <= 0,
                        },
                      ] as const
                    ).map((choice) => {
                      const active = heldOutcome === choice.key;
                      return (
                        <TouchableOpacity
                          key={choice.key}
                          style={[
                            styles.outcomeChip,
                            active && styles.outcomeChipActive,
                            choice.disabled && styles.outcomeChipDisabled,
                          ]}
                          onPress={() => !choice.disabled && setHeldOutcome(choice.key)}
                          disabled={choice.disabled}
                        >
                          <Text
                            style={[
                              styles.outcomeChipText,
                              active && styles.outcomeChipTextActive,
                            ]}
                          >
                            {choice.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              )}

              {/* Optional Note */}
              <TextInput
                style={[styles.textInput, styles.noteInput]}
                value={note}
                onChangeText={setNote}
                placeholder="Optional note (e.g. Extra class, Lab swap, Holiday)"
                placeholderTextColor={Colors.dark.textMuted}
              />

              {/* Preview & Validation */}
              <View style={styles.previewBox}>
                {spec.valid ? (
                  <Text style={styles.previewText}>
                    Held: {displayHeld} → {spec.nextHeld}   ·   Attended: {displayAttended} →{' '}
                    {spec.nextAttended}
                  </Text>
                ) : (
                  <Text style={styles.validationText}>{spec.validationMessage}</Text>
                )}
              </View>

              <TouchableOpacity
                style={[
                  styles.applyButton,
                  (!spec.valid || savingAdjustment) && styles.buttonDisabled,
                ]}
                onPress={handleConfirmAdjustment}
                disabled={!spec.valid || savingAdjustment}
              >
                <Ionicons name="checkmark" size={18} color={Colors.dark.bg} />
                <Text style={styles.applyButtonText}>
                  {savingAdjustment ? 'Saving...' : 'Save Class Update'}
                </Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Recorded Dated Adjustments */}
          {adjustments.length > 0 && (
            <View style={styles.historySection}>
              <Text style={[styles.sectionLabel, { marginTop: Spacing.xl }]}>
                DATED ADJUSTMENTS ({adjustments.length})
              </Text>
              {adjustments.map((adj) => {
                const parsed = parseDate(adj.date);
                const dateLabel = !isNaN(parsed.getTime())
                  ? `${getDayOfWeek(parsed).slice(0, 3)}, ${formatDateDisplay(parsed)}`
                  : adj.date;
                const desc =
                  MANUAL_ADJUSTMENT_META[adj.action_type]?.description ?? adj.action_type;
                const effectiveEnd = getEffectiveEndDateStr(semesterEnd, todayStr);
                const outsideWindow =
                  !semesterStart || adj.date < semesterStart || adj.date > effectiveEnd;

                return (
                  <View key={adj.id} style={styles.adjustmentRow}>
                    <View style={styles.adjustmentRowInfo}>
                      <Text style={styles.adjustmentDate}>
                        {dateLabel}
                        {outsideWindow ? ' (Outside semester)' : ''}
                      </Text>
                      <Text style={styles.adjustmentDesc}>
                        {desc}
                        {adj.note ? ` · ${adj.note}` : ''}
                      </Text>
                    </View>
                    <TouchableOpacity
                      onPress={() => onDeleteAdjustment(adj.id)}
                      hitSlop={8}
                      style={styles.deleteAdjustmentBtn}
                    >
                      <Ionicons name="trash-outline" size={16} color={Colors.brand} />
                    </TouchableOpacity>
                  </View>
                );
              })}
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.dark.bg,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: Spacing.xl,
    paddingTop: Spacing['2xl'],
    paddingBottom: Spacing.base,
    borderBottomWidth: 1,
    borderBottomColor: Colors.dark.border,
    backgroundColor: Colors.dark.bgElevated,
  },
  headerTitleWrap: {
    flex: 1,
    marginRight: Spacing.md,
  },
  title: {
    fontSize: Typography.size.lg,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.text,
  },
  subtitle: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
    marginTop: 2,
  },
  closeButton: {
    padding: Spacing.xs,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: Spacing.xl,
  },
  sectionLabel: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.textMuted,
    letterSpacing: Typography.letterSpacing.widest,
    marginBottom: Spacing.sm,
  },
  renameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  textInput: {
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
  saveNameButton: {
    backgroundColor: Colors.dark.bgElevated,
    borderRadius: BorderRadius.md,
    paddingVertical: Spacing.md,
    paddingHorizontal: Spacing.base,
    borderWidth: 1,
    borderColor: Colors.amber,
  },
  saveNameText: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.semibold,
    color: Colors.amber,
  },
  presetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  presetCard: {
    width: '48%',
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    padding: Spacing.md,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  presetTextWrap: {
    flex: 1,
  },
  presetLabel: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
  },
  presetSublabel: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
    marginTop: 1,
  },
  adjustmentCard: {
    marginTop: Spacing.lg,
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.lg,
    padding: Spacing.base,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    gap: Spacing.md,
  },
  questionTitle: {
    fontSize: Typography.size.base,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
  },
  quickDateRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
    alignItems: 'center',
  },
  quickDateChip: {
    paddingVertical: Spacing.xs + 2,
    paddingHorizontal: Spacing.md,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.dark.bgElevated,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  quickDateChipActive: {
    backgroundColor: Colors.amber,
    borderColor: Colors.amber,
  },
  quickDateText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.medium,
    color: Colors.dark.textSecondary,
  },
  quickDateTextActive: {
    color: '#0C0A09',
    fontWeight: Typography.weight.bold,
  },
  datePickerButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: Spacing.xs + 2,
    paddingHorizontal: Spacing.md,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.dark.bgElevated,
    borderWidth: 1,
    borderColor: Colors.amber,
  },
  datePickerText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
  },
  pickerContainer: {
    backgroundColor: Colors.dark.bgElevated,
    borderRadius: BorderRadius.md,
    overflow: 'hidden',
  },
  outcomeSection: {
    gap: Spacing.xs,
  },
  outcomePrompt: {
    fontSize: Typography.size.sm,
    color: Colors.dark.textSecondary,
    fontWeight: Typography.weight.medium,
  },
  outcomeRow: {
    gap: Spacing.xs,
  },
  outcomeChip: {
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.dark.bgElevated,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  outcomeChipActive: {
    borderColor: Colors.brand,
    backgroundColor: Colors.brandWash,
  },
  outcomeChipDisabled: {
    opacity: 0.4,
  },
  outcomeChipText: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textSecondary,
  },
  outcomeChipTextActive: {
    color: Colors.dark.text,
    fontWeight: Typography.weight.semibold,
  },
  noteInput: {
    flex: 0,
    backgroundColor: Colors.dark.bgElevated,
  },
  previewBox: {
    paddingVertical: Spacing.xs,
    paddingHorizontal: Spacing.sm,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.dark.bgElevated,
  },
  previewText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.medium,
    color: Colors.amber,
  },
  validationText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.medium,
    color: Colors.danger,
  },
  applyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    backgroundColor: Colors.brand,
    borderRadius: BorderRadius.md,
    paddingVertical: Spacing.md,
  },
  applyButtonText: {
    fontSize: Typography.size.base,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.bg,
  },
  buttonDisabled: {
    opacity: 0.45,
  },
  historySection: {
    gap: Spacing.xs,
  },
  adjustmentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  adjustmentRowInfo: {
    flex: 1,
    marginRight: Spacing.sm,
  },
  adjustmentDate: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
  },
  adjustmentDesc: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
    marginTop: 2,
  },
  deleteAdjustmentBtn: {
    padding: Spacing.xs,
  },
});
