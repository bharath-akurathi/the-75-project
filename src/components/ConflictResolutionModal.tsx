/**
 * The 75 Project — Conflict Resolution Modal
 * Displays overlap minutes, affected schedules, cascading conflict warnings,
 * and safe resolution options (shorten, shift, replace, cancel).
 */

import React from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Colors } from '@/theme/colors';
import { BorderRadius, Spacing } from '@/theme/spacing';
import { Typography } from '@/theme/typography';
import { formatMinutesRange } from '@/utils/timeHelpers';
import type {
  ConflictResolutionOption,
  IntervalConflict,
} from '@/services/conflictResolver';

interface ConflictResolutionModalProps {
  visible: boolean;
  incomingLabel: string;
  incomingTimeRange: string;
  conflict: IntervalConflict | null;
  options: ConflictResolutionOption[];
  onSelectOption: (option: ConflictResolutionOption) => void;
  onCancel: () => void;
}

export function ConflictResolutionModal({
  visible,
  incomingLabel,
  incomingTimeRange,
  conflict,
  options,
  onSelectOption,
  onCancel,
}: ConflictResolutionModalProps) {
  if (!conflict) return null;

  const existing = conflict.existingRevision;
  const existingRange = formatMinutesRange(existing.start_minute, existing.end_minute);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={styles.headerTitleRow}>
              <Ionicons name="warning" size={20} color={Colors.warning} />
              <Text style={styles.title}>Schedule Conflict</Text>
            </View>
            <TouchableOpacity onPress={onCancel} accessibilityLabel="Close conflict dialog">
              <Ionicons name="close" size={22} color={Colors.dark.textSecondary} />
            </TouchableOpacity>
          </View>

          <View style={styles.summaryCard}>
            <Text style={styles.summaryText}>
              <Text style={styles.bold}>{incomingLabel}</Text> ({incomingTimeRange}) overlaps{' '}
              <Text style={styles.bold}>{existing.subject_name ?? 'Existing class'}</Text> ({existingRange}) by{' '}
              <Text style={styles.overlapHighlight}>{conflict.overlapMinutes} min</Text> on{' '}
              {existing.day_of_week}.
            </Text>
          </View>

          <ScrollView style={styles.optionsList} showsVerticalScrollIndicator={false}>
            {options.map((opt) => (
              <TouchableOpacity
                key={opt.id}
                style={[
                  styles.optionCard,
                  !opt.isValid && styles.optionCardWarning,
                ]}
                onPress={() => opt.isValid && onSelectOption(opt)}
                disabled={!opt.isValid}
              >
                <View style={styles.optionHeader}>
                  <Text style={styles.optionLabel}>{opt.label}</Text>
                  {!opt.isValid && (
                    <Text style={styles.cascadeBadge}>Cascades</Text>
                  )}
                </View>
                <Text style={styles.optionDesc}>{opt.description}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          <TouchableOpacity style={styles.cancelBtn} onPress={onCancel}>
            <Text style={styles.cancelText}>Cancel</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.72)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: Colors.dark.bgElevated,
    borderTopLeftRadius: BorderRadius.xl,
    borderTopRightRadius: BorderRadius.xl,
    padding: Spacing.lg,
    maxHeight: '82%',
    borderTopWidth: 1,
    borderColor: Colors.dark.border,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: Spacing.md,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  title: {
    fontSize: Typography.size.lg,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.text,
  },
  summaryCard: {
    backgroundColor: Colors.warningBg,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.warning,
    padding: Spacing.md,
    marginBottom: Spacing.md,
  },
  summaryText: {
    fontSize: Typography.size.sm,
    color: Colors.dark.text,
    lineHeight: 20,
  },
  bold: {
    fontWeight: Typography.weight.bold,
  },
  overlapHighlight: {
    fontWeight: Typography.weight.bold,
    color: Colors.warning,
  },
  optionsList: {
    maxHeight: 320,
  },
  optionCard: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    padding: Spacing.md,
    marginBottom: Spacing.sm,
  },
  optionCardWarning: {
    opacity: 0.55,
    borderColor: Colors.danger,
  },
  optionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  optionLabel: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
    flex: 1,
  },
  cascadeBadge: {
    fontSize: 11,
    fontWeight: Typography.weight.bold,
    color: Colors.danger,
  },
  optionDesc: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textSecondary,
    marginTop: 4,
  },
  cancelBtn: {
    marginTop: Spacing.sm,
    paddingVertical: Spacing.md,
    borderRadius: BorderRadius.md,
    backgroundColor: Colors.dark.bgCard,
    alignItems: 'center',
  },
  cancelText: {
    fontSize: Typography.size.base,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.textSecondary,
  },
});
