/**
 * The 75 Project — Subject attendance card for Insights
 */

import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  formatAttendancePercentage,
  isAttendanceEligible,
} from '@/database/calculations';
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';
import { Spacing } from '@/theme/spacing';

interface SubjectRowProps {
  subjectName: string;
  percentage: number;
  safeBunks: number;
  classesNeeded: number;
  held: number;
  attended: number;
  onPress?: () => void;
}

export function SubjectRow({
  subjectName,
  percentage,
  safeBunks,
  classesNeeded,
  held,
  attended,
  onPress,
}: SubjectRowProps) {
  const hasClasses = held > 0;
  const eligible = isAttendanceEligible(attended, held);
  const color = !eligible ? Colors.danger : percentage >= 85 ? Colors.success : Colors.amber;
  const barWidth = Math.min(100, Math.max(0, percentage));
  const percentageLabel = formatAttendancePercentage(attended, held);
  const status = !eligible
    ? { icon: 'warning' as const, text: `Need ${classesNeeded} more`, color: Colors.danger, bg: Colors.dangerBg }
    : safeBunks > 0
      ? { icon: 'shield-checkmark' as const, text: `Can skip ${safeBunks}`, color: Colors.success, bg: Colors.successBg }
      : { icon: 'alert-circle' as const, text: 'No skips left', color: Colors.amber, bg: Colors.warningBg };

  const content = (
    <>
      <View style={styles.header}>
        <View style={styles.title}>
          <Text style={styles.subjectName} numberOfLines={2}>{subjectName}</Text>
          {!hasClasses && <Text style={styles.caption}>{percentageLabel}</Text>}
        </View>
        {hasClasses && <Text style={[styles.percentage, { color }]}>{percentageLabel}</Text>}
        {onPress && <Ionicons name="chevron-forward" size={16} color={Colors.dark.textSecondary} />}
      </View>

      {hasClasses && (
        <>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${barWidth}%`, backgroundColor: color }]} />
            <View style={styles.threshold} />
          </View>
          <View style={styles.stats}>
            <Text style={styles.caption}>{attended}/{held} attended</Text>
            <View style={[styles.badge, { backgroundColor: status.bg }]}>
              <Ionicons name={status.icon} size={14} color={status.color} />
              <Text style={[styles.badgeText, { color: status.color }]}>{status.text}</Text>
            </View>
          </View>
        </>
      )}
    </>
  );

  if (onPress) {
    return (
      <TouchableOpacity accessibilityRole="button" style={styles.card} onPress={onPress} activeOpacity={0.75}>
        {content}
      </TouchableOpacity>
    );
  }

  return <View style={styles.card}>{content}</View>;
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: Colors.dark.bgCard,
    borderColor: Colors.dark.border,
    borderWidth: 1,
    borderRadius: 22,
    padding: Spacing.base,
    marginTop: Spacing.md,
    gap: Spacing.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  title: {
    flex: 1,
    gap: Spacing.xs,
    marginRight: Spacing.xs,
  },
  subjectName: {
    fontSize: Typography.size.md,
    fontWeight: Typography.weight.bold,
    letterSpacing: -0.3,
    color: Colors.dark.text,
  },
  percentage: {
    fontSize: Typography.size.lg,
    fontWeight: Typography.weight.bold,
    fontVariant: ['tabular-nums'],
    letterSpacing: -0.5,
  },
  track: {
    height: 6,
    backgroundColor: Colors.dark.border,
    borderRadius: 3,
  },
  fill: {
    height: '100%',
    borderRadius: 3,
  },
  threshold: {
    position: 'absolute',
    left: '75%',
    top: -3,
    bottom: -3,
    width: 2,
    marginLeft: -1,
    backgroundColor: Colors.dark.textMuted,
    borderRadius: 1,
  },
  stats: {
    flexWrap: 'wrap',
    gap: Spacing.sm,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  caption: {
    fontSize: Typography.size.sm,
    color: Colors.dark.textSecondary,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    maxWidth: '100%',
    borderRadius: 24,
    paddingHorizontal: 10,
    paddingVertical: Spacing.xs,
  },
  badgeText: {
    flexShrink: 1,
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.semibold,
  },
});
