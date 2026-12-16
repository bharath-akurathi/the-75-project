/**
 * The 75 Project — Period Card Component
 * Shows subject info (including LAB/EXTRA badges & period spans) with 3 status buttons + cancel action
 */

import React from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Alert,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';
import { Spacing, BorderRadius } from '@/theme/spacing';
import { formatTime } from '@/utils/dateHelpers';

export type PeriodStatus = 'present' | 'absent' | 'cancelled';

interface PeriodCardProps {
  periodNum: number;
  endPeriodNum?: number | null;
  subjectName: string;
  subjectType: string;
  startTime?: string;
  endTime?: string;
  status: PeriodStatus;
  disabled?: boolean;
  isExtra?: boolean;
  onStatusChange: (status: PeriodStatus) => void;
  onDelete?: () => void;
}

const STATUS_BUTTONS: Array<{
  key: PeriodStatus;
  label: string;
  activeIcon: keyof typeof Ionicons.glyphMap;
  inactiveIcon: keyof typeof Ionicons.glyphMap;
  color: string;
}> = [
  {
    key: 'present',
    label: 'Present',
    activeIcon: 'checkmark-circle',
    inactiveIcon: 'checkmark-circle-outline',
    color: Colors.success,
  },
  {
    key: 'absent',
    label: 'Absent',
    activeIcon: 'close-circle',
    inactiveIcon: 'close-circle-outline',
    color: Colors.absent.text,
  },
  {
    key: 'cancelled',
    label: 'Cancelled',
    activeIcon: 'ban',
    inactiveIcon: 'ban-outline',
    color: Colors.cancelled.text,
  },
];

export function PeriodCard({
  periodNum,
  endPeriodNum,
  subjectName,
  subjectType,
  startTime,
  endTime,
  status,
  disabled = false,
  isExtra = false,
  onStatusChange,
  onDelete,
}: PeriodCardProps) {
  const statusColors = {
    present: Colors.present,
    absent: Colors.absent,
    cancelled: Colors.cancelled,
  };

  const currentColors = statusColors[status];
  const isLab = subjectType === 'lab';
  const hasSpannedPeriods = Boolean(endPeriodNum && endPeriodNum > periodNum);

  const periodBadgeLabel = hasSpannedPeriods ? `P${periodNum}-${endPeriodNum}` : `P${periodNum}`;
  const periodRangeLabel = hasSpannedPeriods
    ? `Periods ${periodNum}-${endPeriodNum}`
    : `Period ${periodNum}`;

  const timeDisplay =
    startTime && endTime
      ? `${formatTime(startTime)} - ${formatTime(endTime)}`
      : periodRangeLabel;

  const handleStatusPress = (newStatus: PeriodStatus) => {
    if (disabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onStatusChange(newStatus);
  };

  const handleDelete = () => {
    if (disabled || !onDelete) return;
    Alert.alert(
      isExtra ? 'Remove Extra Class' : 'Cancel Period',
      isExtra
        ? `Remove extra class "${subjectName}" (${periodRangeLabel}) from today?`
        : `Mark "${subjectName}" (${periodRangeLabel}) as cancelled for today?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: isExtra ? 'Remove' : 'Mark Cancelled',
          style: 'destructive',
          onPress: () => {
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
            onDelete();
          },
        },
      ]
    );
  };

  return (
    <View style={[styles.card, { backgroundColor: currentColors.bg, borderColor: currentColors.border }]}>
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <View style={[styles.periodBadge, { backgroundColor: currentColors.border }]}>
            <Text style={[styles.periodNum, { color: currentColors.text }]}>
              {periodBadgeLabel}
            </Text>
          </View>
          <View style={styles.subjectInfo}>
            <View style={styles.subjectTitleRow}>
              <Text style={styles.subjectName} numberOfLines={1}>
                {subjectName}
              </Text>
              {isLab && (
                <View style={styles.labBadge}>
                  <Text style={styles.labBadgeText}>LAB</Text>
                </View>
              )}
              {isExtra && (
                <View style={styles.extraBadge}>
                  <Text style={styles.extraBadgeText}>EXTRA</Text>
                </View>
              )}
            </View>
            <Text style={styles.timeText}>{timeDisplay}</Text>
          </View>
        </View>

        {onDelete && (
          <TouchableOpacity
            onPress={handleDelete}
            style={styles.trashButton}
            hitSlop={8}
            disabled={disabled}
          >
            <Ionicons name="trash-outline" size={14} color={Colors.dark.textMuted} />
          </TouchableOpacity>
        )}
      </View>

      <View style={styles.buttonRow}>
        {STATUS_BUTTONS.map((btn) => {
          const isActive = status === btn.key;
          return (
            <TouchableOpacity
              key={btn.key}
              style={[
                styles.statusButton,
                isActive && styles.activeButton,
                isActive && { backgroundColor: btn.color, borderColor: btn.color },
              ]}
              onPress={() => handleStatusPress(btn.key)}
              disabled={disabled}
            >
              <Ionicons
                name={isActive ? btn.activeIcon : btn.inactiveIcon}
                size={16}
                color={isActive ? '#fff' : btn.color}
              />
              <Text
                style={[
                  styles.buttonText,
                  isActive && styles.activeButtonText,
                  { color: isActive ? '#fff' : btn.color },
                ]}
              >
                {btn.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: BorderRadius.lg,
    borderWidth: 1,
    padding: Spacing.base,
    marginBottom: Spacing.md,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.md,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  periodBadge: {
    minWidth: 38,
    height: 36,
    paddingHorizontal: 8,
    borderRadius: BorderRadius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: Spacing.md,
  },
  periodNum: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.bold,
  },
  subjectInfo: {
    flex: 1,
  },
  subjectTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  subjectName: {
    fontSize: Typography.size.md,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
    flexShrink: 1,
  },
  labBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: BorderRadius.full,
    backgroundColor: 'rgba(245, 158, 11, 0.16)',
    borderWidth: 1,
    borderColor: Colors.amber,
  },
  labBadgeText: {
    fontSize: 10,
    fontWeight: Typography.weight.bold,
    color: Colors.amber,
    letterSpacing: Typography.letterSpacing.wider,
  },
  extraBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: BorderRadius.full,
    backgroundColor: 'rgba(244, 63, 94, 0.16)',
    borderWidth: 1,
    borderColor: Colors.rose,
  },
  extraBadgeText: {
    fontSize: 10,
    fontWeight: Typography.weight.bold,
    color: Colors.rose,
    letterSpacing: Typography.letterSpacing.wider,
  },
  timeText: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
    marginTop: 2,
  },
  trashButton: {
    padding: Spacing.xs,
    marginLeft: Spacing.sm,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  statusButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: Spacing.sm,
    borderRadius: BorderRadius.sm,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    backgroundColor: 'rgba(255, 255, 255, 0.03)',
  },
  activeButton: {
    borderWidth: 1,
  },
  buttonText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.medium,
  },
  activeButtonText: {
    fontWeight: Typography.weight.bold,
  },
});
