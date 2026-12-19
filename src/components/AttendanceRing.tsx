/**
 * The 75 Project — Attendance Ring Component
 * Smooth animated SVG circular progress indicator with 75% threshold marker
 */

import React, { useEffect } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Animated, {
  Easing,
  useAnimatedProps,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Line } from 'react-native-svg';
import {
  formatAttendancePercentage,
  isAttendanceEligible,
} from '@/database/calculations';
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

interface AttendanceRingProps {
  percentage: number;
  attended?: number;
  held?: number;
  size?: number;
  strokeWidth?: number;
  label?: string;
  sublabel?: string;
}

/**
 * Renders a circular attendance percentage gauge with a 75% threshold marker.
 */
export function AttendanceRing({
  percentage,
  attended,
  held,
  size = 180,
  strokeWidth = 12,
  label,
  sublabel,
}: AttendanceRingProps) {
  const hasCounts = attended !== undefined && held !== undefined;
  const isZeroHeld = hasCounts && held === 0;
  const isEligible = hasCounts
    ? isAttendanceEligible(attended!, held!)
    : percentage >= 75;

  const getColor = () => {
    if (isZeroHeld) return Colors.dark.textMuted;
    if (!isEligible) return Colors.danger;
    if (percentage >= 85) return Colors.success;
    return Colors.amber;
  };

  const displayPercentage = isZeroHeld ? 0 : Math.min(100, Math.max(0, percentage));
  const percentageLabel = hasCounts
    ? formatAttendancePercentage(attended!, held!)
    : `${percentage.toFixed(2)}%`;
  const color = getColor();

  const center = size / 2;
  const radius = (size - strokeWidth) / 2 - 12;
  const circumference = 2 * Math.PI * radius;

  const progress = useSharedValue(0);

  useEffect(() => {
    progress.value = withTiming(displayPercentage / 100, {
      duration: 550,
      easing: Easing.out(Easing.cubic),
    });
  }, [displayPercentage, progress]);

  const animatedProps = useAnimatedProps(() => ({
    strokeDashoffset: circumference * (1 - progress.value),
  }));

  // Radial tick mark at 75% (starting from top -90deg -> 180deg = 9 o'clock)
  const thresholdAngleRad = ((0.75 * 360 - 90) * Math.PI) / 180;
  const tickInnerR = radius - strokeWidth * 0.55;
  const tickOuterR = radius + strokeWidth * 0.8;
  const x1 = center + tickInnerR * Math.cos(thresholdAngleRad);
  const y1 = center + tickInnerR * Math.sin(thresholdAngleRad);
  const x2 = center + tickOuterR * Math.cos(thresholdAngleRad);
  const y2 = center + tickOuterR * Math.sin(thresholdAngleRad);

  return (
    <View style={[styles.container, { width: size, height: size }]}>
      <Svg width={size} height={size}>
        {Array.from({ length: 60 }, (_, index) => (
          <Line
            key={index}
            x1={center}
            x2={center}
            y1={1}
            y2={index % 5 === 0 ? 8 : 5}
            rotation={index * 6}
            originX={center}
            originY={center}
            stroke={index === 45 ? Colors.brand : Colors.dark.textMuted}
            strokeWidth={index % 5 === 0 ? 2 : 1}
          />
        ))}
        <Circle
          cx={center}
          cy={center}
          r={radius}
          stroke={Colors.dark.border}
          strokeWidth={strokeWidth}
          fill="none"
        />
        <AnimatedCircle
          cx={center}
          cy={center}
          r={radius}
          stroke={color}
          strokeWidth={strokeWidth}
          strokeDasharray={`${circumference} ${circumference}`}
          animatedProps={animatedProps}
          strokeLinecap="round"
          fill="none"
          originX={center}
          originY={center}
          rotation="-90"
        />
        <Line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={Colors.dark.text}
          strokeWidth={2}
          strokeLinecap="round"
        />
      </Svg>

      <View style={[StyleSheet.absoluteFill, styles.centerContent]}>
        <Text
          style={[
            isZeroHeld ? styles.noClassesText : styles.percentageText,
            { color },
          ]}
          adjustsFontSizeToFit
          numberOfLines={isZeroHeld ? 2 : 1}
        >
          {percentageLabel}
        </Text>
        {label && <Text style={styles.label}>{label}</Text>}
        {sublabel && <Text style={styles.sublabel}>{sublabel}</Text>}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerContent: {
    paddingHorizontal: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  percentageText: {
    fontSize: Typography.size['3xl'],
    fontWeight: Typography.weight.heavy,
    letterSpacing: -1.6,
  },
  noClassesText: {
    fontSize: Typography.size.md,
    fontWeight: Typography.weight.bold,
    textAlign: 'center',
    paddingHorizontal: 16,
  },
  label: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.medium,
    color: Colors.dark.textSecondary,
    marginTop: 2,
  },
  sublabel: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
    marginTop: 2,
  },
});
