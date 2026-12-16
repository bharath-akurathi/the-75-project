import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { useTheme } from '@/lib/theme/ThemeContext';
import {
  formatAttendancePercentage,
  isAttendanceEligible,
} from '@/lib/database/calculations';

interface ThresholdRingProps {
  percentage: number; // 0..1 fraction
  threshold: number;  // 0..1 fraction
  attended?: number;
  held?: number;
  size?: number;
  strokeWidth?: number;
}

export function ThresholdRing({
  percentage,
  threshold,
  attended,
  held,
  size = 64,
  strokeWidth = 6,
}: ThresholdRingProps) {
  const { colors } = useTheme();
  const hasCounts = attended !== undefined && held !== undefined;
  const isZeroHeld = hasCounts && held === 0;

  const radius = (size - strokeWidth) / 2;
  const circumference = radius * 2 * Math.PI;
  const clampedFraction = isZeroHeld ? 0 : Math.max(0, Math.min(percentage, 1));
  const strokeDashoffset = circumference - clampedFraction * circumference;

  const isSafe = hasCounts
    ? isAttendanceEligible(attended!, held!)
    : percentage >= threshold;
  const isWarning = !isZeroHeld && !isSafe && percentage >= threshold - 0.03;
  const color = isZeroHeld
    ? colors.textSecondary
    : isSafe
      ? colors.safe
      : isWarning
        ? colors.warning
        : colors.danger;

  const thresholdAngle = threshold * 360 - 90;
  const markerRadius = Math.max(1, radius + strokeWidth * 0.25);
  const tickX = size / 2 + markerRadius * Math.cos((thresholdAngle * Math.PI) / 180);
  const tickY = size / 2 + markerRadius * Math.sin((thresholdAngle * Math.PI) / 180);

  const label = hasCounts
    ? held === 0
      ? '0/0'
      : formatAttendancePercentage(attended!, held!)
    : `${(clampedFraction * 100).toFixed(2)}%`;

  return (
    <View style={{ width: size, height: size, justifyContent: 'center', alignItems: 'center' }}>
      <Svg width={size} height={size}>
        <Circle
          stroke={colors.surfaceElevated}
          fill="none"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          strokeWidth={strokeWidth}
        />
        <Circle
          stroke={color}
          fill="none"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          strokeWidth={strokeWidth}
          strokeDasharray={`${circumference} ${circumference}`}
          strokeDashoffset={strokeDashoffset}
          strokeLinecap="round"
          originX={size / 2}
          originY={size / 2}
          rotation="-90"
        />
        <Circle cx={tickX} cy={tickY} r={2} fill={colors.danger} />
      </Svg>
      <View style={[StyleSheet.absoluteFill, { justifyContent: 'center', alignItems: 'center' }]}>
        <Text
          style={{
            color: colors.text,
            fontSize: size * 0.21,
            fontWeight: '700',
          }}
          numberOfLines={1}
        >
          {label}
        </Text>
      </View>
    </View>
  );
}
