/**
 * The 75 Project — Period Card Component
 * Shows subject info (including LAB badge) with 3 one-tap status buttons
 */

import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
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
  onStatusChange: (status: PeriodStatus) => void;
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

/**
 * Displays a scheduled class period with one-tap Present, Absent, and Cancelled controls.
 */
export function PeriodCard({
  periodNum,
  endPeriodNum,
  subjectName,
  subjectType,
  startTime,
  endTime,
  status,
  disabled = false,
  onStatusChange,
}: PeriodCardProps) {
  const statusColors = {
    present: Colors.present,
    absent: Colors.absent,
    cancelled: Colors.cancelled,
  };

  const currentColors = statusColors[status];
  const isLab = subjectType === 'lab';
  const hasSpannedPeriods = Boolean(endPeriodNum && endPeriodNum > periodNum);

  const handleStatusPress = (newStatus: PeriodStatus) => {
    if (disabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onStatusChange(newStatus);
  };

  const periodBadgeLabel = hasSpannedPeriods ? `P${periodNum}-${endPeriodNum}` : `P${periodNum}`;
  const periodRangeLabel = hasSpannedPeriods
    ? `Periods ${periodNum}-${endPeriodNum}`
    : `Period ${periodNum}`;

  const timeDisplay =
    startTime && endTime
      ? `${formatTime(startTime)} - ${formatTime(endTime)}`
      : periodRangeLabel;

  return (
    <View style={[styles.card, { backgroundColor: currentColors.bg, borderColor: currentColors.border }]}>
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <View style={[styles.periodBadge, { backgroundColor: currentColors.border }]}>
            <Text style={[styles.periodNum, { color: currentColors.text }]}>{periodBadgeLabel}</Text>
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
            </View>
            <Text style={styles.timeText}>{timeDisplay}</Text>
          </View>
        </View>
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
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: Spacing.md,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  periodBadge: {
    width: 36,
    height: 36,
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
    gap: Spacing.xs + 2,
    marginBottom: 2,
  },
  subjectName: {
    fontSize: Typography.size.md,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
    flexShrink: 1,
  },
  labBadge: {
    paddingVertical: 1,
    paddingHorizontal: 6,
    borderRadius: 4,
    backgroundColor: Colors.warningBg,
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.35)',
  },
  labBadgeText: {
    fontSize: 10,
    fontWeight: Typography.weight.bold,
    color: Colors.amber,
    letterSpacing: Typography.letterSpacing.wide,
  },
  timeText: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
    letterSpacing: Typography.letterSpacing.wide,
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
    gap: 4,
    paddingVertical: Spacing.sm,
    borderRadius: BorderRadius.sm,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    backgroundColor: 'transparent',
  },
  activeButton: {
    borderWidth: 1,
  },
  buttonText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.medium,
  },
  activeButtonText: {
    color: '#fff',
  },
});
