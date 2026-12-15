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
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

interface AttendanceRingProps {
  percentage: number;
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
  size = 180,
  strokeWidth = 12,
  label,
  sublabel,
}: AttendanceRingProps) {
  const getColor = () => {
    if (percentage >= 85) return Colors.success;
    if (percentage >= 75) return Colors.amber;
    return Colors.danger;
  };

  const displayPercentage = Math.min(100, Math.max(0, percentage));
  const color = getColor();

  const center = size / 2;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  const progress = useSharedValue(displayPercentage / 100);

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
  const tickOuterR = radius + strokeWidth * 0.55;
  const x1 = center + tickInnerR * Math.cos(thresholdAngleRad);
  const y1 = center + tickInnerR * Math.sin(thresholdAngleRad);
  const x2 = center + tickOuterR * Math.cos(thresholdAngleRad);
  const y2 = center + tickOuterR * Math.sin(thresholdAngleRad);

  return (
    <View style={[styles.container, { width: size, height: size }]}>
      <Svg width={size} height={size}>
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
        <Text style={[styles.percentageText, { color }]}>
          {Math.round(percentage)}%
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
    alignItems: 'center',
    justifyContent: 'center',
  },
  percentageText: {
    fontSize: Typography.size['3xl'],
    fontWeight: Typography.weight.heavy,
    letterSpacing: Typography.letterSpacing.tight,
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
