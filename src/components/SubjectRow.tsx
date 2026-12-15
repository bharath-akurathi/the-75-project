/**
 * The 75 Project — Subject Row Component
 * Used in Insights for per-subject attendance display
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
import { Spacing, BorderRadius } from '@/theme/spacing';

interface SubjectRowProps {
  subjectName: string;
  percentage: number;
  safeBunks: number;
  classesNeeded: number;
  held: number;
  attended: number;
  onPress?: () => void;
}

/**
 * Displays a subject's attendance bar, percentage, and safe-skip / recovery count.
 */
export function SubjectRow({
  subjectName,
  percentage,
  safeBunks,
  classesNeeded,
  held,
  attended,
  onPress,
}: SubjectRowProps) {
  const isZeroHeld = held <= 0;
  const isEligible = isAttendanceEligible(attended, held);

  const getColor = () => {
    if (isZeroHeld) return Colors.dark.textMuted;
    if (!isEligible) return Colors.danger;
    if (percentage >= 85) return Colors.success;
    return Colors.amber;
  };

  const color = getColor();
  const barWidth = isZeroHeld ? 0 : Math.min(100, Math.max(0, percentage));
  const isInDanger = held > 0 && !isEligible;
  const isSafe = held > 0 && isEligible && safeBunks > 0;
  const percentageLabel = formatAttendancePercentage(attended, held);

  const content = (
    <>
      <View style={styles.header}>
        <Text style={styles.subjectName} numberOfLines={1}>{subjectName}</Text>
        <View style={styles.percentageContainer}>
          <Text style={[isZeroHeld ? styles.zeroPercentage : styles.percentage, { color }]}>
            {percentageLabel}
          </Text>
          {onPress && (
            <Ionicons name="chevron-forward" size={16} color={Colors.dark.textMuted} />
          )}
        </View>
      </View>

      {/* Progress bar */}
      <View style={styles.barContainer}>
        <View style={[styles.barFill, { width: `${barWidth}%`, backgroundColor: color }]} />
        {/* 75% marker */}
        <View style={styles.thresholdLine} />
      </View>

      {/* Stats row */}
      <View style={styles.statsRow}>
        <Text style={styles.statsText}>{attended}/{held} attended</Text>
        <View style={styles.bunkInfo}>
          {isZeroHeld ? (
            <Text style={[styles.bunkText, { color: Colors.dark.textMuted }]}>
              No classes held
            </Text>
          ) : isSafe ? (
            <>
              <Ionicons name="shield-checkmark" size={13} color={Colors.success} />
              <Text style={[styles.bunkText, { color: Colors.success }]}>
                Can skip {safeBunks}
              </Text>
            </>
          ) : isInDanger ? (
            <>
              <Ionicons name="warning" size={13} color={Colors.danger} />
              <Text style={[styles.bunkText, { color: Colors.danger }]}>
                Need {classesNeeded} more
              </Text>
            </>
          ) : (
            <>
              <Ionicons name="alert-circle" size={13} color={Colors.amber} />
              <Text style={[styles.bunkText, { color: Colors.amber }]}>
                At the edge
              </Text>
            </>
          )}
        </View>
      </View>
    </>
  );

  if (onPress) {
    return (
      <TouchableOpacity style={styles.container} onPress={onPress} activeOpacity={0.75}>
        {content}
      </TouchableOpacity>
    );
  }

  return <View style={styles.container}>{content}</View>;
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.lg,
    padding: Spacing.base,
    marginBottom: Spacing.md,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.sm,
  },
  subjectName: {
    fontSize: Typography.size.base,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
    flex: 1,
    marginRight: Spacing.sm,
  },
  percentageContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  percentage: {
    fontSize: Typography.size.lg,
    fontWeight: Typography.weight.bold,
  },
  zeroPercentage: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.semibold,
  },
  barContainer: {
    height: 6,
    backgroundColor: Colors.dark.border,
    borderRadius: 3,
    marginBottom: Spacing.sm,
    overflow: 'visible',
    position: 'relative',
  },
  barFill: {
    height: '100%',
    borderRadius: 3,
  },
  thresholdLine: {
    position: 'absolute',
    left: '75%',
    top: -3,
    bottom: -3,
    width: 1.5,
    backgroundColor: Colors.dark.textMuted,
    borderRadius: 1,
  },
  statsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  statsText: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
  },
  bunkInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  bunkText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.medium,
  },
});
