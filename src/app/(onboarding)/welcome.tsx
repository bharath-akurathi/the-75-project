import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import Animated, { FadeInUp, ReduceMotion } from 'react-native-reanimated';
import Svg, { G, Path } from 'react-native-svg';
import { Logo } from '@/components/Logo';
import { Colors } from '@/theme/colors';

// A single outline keeps the stacked numeral crisp at any screen density.
const numeral = [
  'M 16 10 H 161 V 47 L 76 199 H 16 L 102 55 H 16 Z',
  'M 179 10 H 309 V 54 H 220 L 217 78',
  'C 228 72 240 69 254 69 C 296 69 321 94 321 133',
  'C 321 178 287 203 238 203 C 193 203 160 181 155 143',
  'H 209 C 212 156 222 163 238 163 C 256 163 267 152 267 135',
  'C 267 117 255 107 238 107 C 225 107 216 111 209 120 H 162 Z',
].join(' ');

function CoverArt() {
  return (
    <Animated.View
      entering={FadeInUp.duration(550).reduceMotion(ReduceMotion.System)}
      style={styles.art}
    >
      <Svg width="100%" height="100%" viewBox="0 0 380 305">
        <G transform="translate(46 35) rotate(-6 160 100) skewX(-7)">
          {Array.from({ length: 14 }, (_, i) => (
            <Path
              key={i}
              d={numeral}
              transform={`translate(${(i - 14) * 2} ${(14 - i) * 4})`}
              stroke={Colors.brand}
              strokeOpacity={0.22 + i * 0.06}
              strokeWidth={1.3}
              fill={Colors.dark.bg}
            />
          ))}
          <Path d={numeral} fill={Colors.brand} />
        </G>
      </Svg>
    </Animated.View>
  );
}

export default function WelcomeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[
        styles.content,
        { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 22 },
      ]}
    >
      <View style={styles.wordmark}>
        <Logo size={38} />
        <Text style={styles.name}>The 75 Project</Text>
      </View>
      <CoverArt />
      <View>
        <Text accessibilityRole="header" style={styles.title}>
          Stay above{'\n'}the line<Text style={styles.period}>.</Text>
        </Text>
        <Text style={styles.body}>
          Track your attendance and see how many classes you can miss while staying at 75%.
        </Text>
        <TouchableOpacity
          accessibilityRole="button"
          style={styles.cta}
          onPress={() => router.push('/(onboarding)/mode')}
          activeOpacity={0.8}
        >
          <Text style={styles.ctaText}>Set up my timetable</Text>
          <Ionicons name="arrow-forward" size={24} color={Colors.dark.bg} />
        </TouchableOpacity>
        <View style={styles.privacy}>
          <Ionicons name="lock-closed-outline" size={15} color={Colors.dark.textMuted} />
          <Text style={styles.note}>Your data stays on this device</Text>
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.dark.bg },
  content: {
    flexGrow: 1, justifyContent: 'space-between', width: '100%', maxWidth: 540,
    alignSelf: 'center', paddingHorizontal: 24, gap: 22,
  },
  wordmark: { flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: -8 },
  name: { fontWeight: '700', letterSpacing: -0.8, fontSize: 21, color: Colors.dark.text },
  art: { width: '100%', aspectRatio: 380 / 305, alignSelf: 'center' },
  title: { color: Colors.dark.text, fontSize: 51, lineHeight: 54, fontWeight: '800', letterSpacing: -2.8 },
  period: { color: Colors.brand },
  body: { color: Colors.dark.textSecondary, fontSize: 17, lineHeight: 25, marginTop: 16 },
  cta: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: Colors.brand, borderRadius: 34, paddingHorizontal: 24, minHeight: 62,
    paddingVertical: 12, marginTop: 32,
  },
  ctaText: { fontSize: 17, fontWeight: '700', color: Colors.dark.bg, flexShrink: 1 },
  privacy: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, marginTop: 18 },
  note: { color: Colors.dark.textMuted, fontSize: 13, flexShrink: 1 },
});
