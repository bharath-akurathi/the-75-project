/**
 * The 75 Project — Insights Screen (The Bunk Meter)
 * Shows aggregate or per-subject attendance stats
 */

import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  RefreshControl,
  TouchableOpacity,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';
import { useFocusEffect, useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { getPreferences, setCalculationMode } from '@/database/queries';
import {
  calculateAggregate,
  calculatePerSubject,
  type AggregateResult,
  type SubjectResult,
} from '@/database/calculations';
import { AttendanceRing } from '@/components/AttendanceRing';
import { SubjectRow } from '@/components/SubjectRow';
import { EmptyState } from '@/components/EmptyState';
import { Colors } from '@/theme/colors';

export default function InsightsScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<'aggregate' | 'per_subject'>('aggregate');
  const [aggregateData, setAggregateData] = useState<AggregateResult | null>(null);
  const [subjectData, setSubjectData] = useState<SubjectResult[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [hasData, setHasData] = useState(false);

  const loadData = useCallback(async () => {
    const prefs = await getPreferences(db);
    setMode(prefs.calculation_mode);

    if (!prefs.semester_start) {
      setHasData(false);
      return;
    }

    // Always fetch per-subject data so we can show it in both modes
    const subjectResults = await calculatePerSubject(db, prefs.semester_start);
    setSubjectData(subjectResults);

    if (prefs.calculation_mode === 'aggregate') {
      const result = await calculateAggregate(db, prefs.semester_start);
      setAggregateData(result);
      setHasData(result.totalHeld > 0 || subjectResults.length > 0);
    } else {
      setHasData(subjectResults.length > 0);
    }
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [loadData])
  );

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await loadData();
    } finally {
      setRefreshing(false);
    }
  };

  const handleSwitchMode = async (nextMode: 'aggregate' | 'per_subject') => {
    if (nextMode === mode) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    await setCalculationMode(db, nextMode);
    await loadData();
  };

  const handleOpenSubject = (subjectId: number) => {
    router.push({ pathname: '/manage-subjects', params: { subjectId: String(subjectId) } });
  };

  const overall = mode === 'aggregate' ? aggregateData : null;

  return (
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: insets.top + 16 }]}>
        <Text accessibilityRole="header" style={styles.title}>
          Insights<Text style={styles.dot}>.</Text>
        </Text>
        <View style={styles.toggle}>
          {(['aggregate', 'per_subject'] as const).map(option => {
            const selected = option === mode;
            return (
              <TouchableOpacity
                key={option}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                style={[styles.option, selected && styles.selected]}
                onPress={() => handleSwitchMode(option)}
              >
                <Text style={[styles.optionLabel, selected && styles.selectedLabel]}>
                  {option === 'aggregate' ? 'Overall' : 'By subject'}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.brand} />
        }
      >
        {!hasData ? (
          <EmptyState
            icon="stats-chart-outline"
            title="No attendance yet"
            subtitle="Add classes to your timetable in Settings to see your progress."
          />
        ) : (
          <>
            {overall && (
              <>
                <View style={styles.overview}>
                  <AttendanceRing
                    percentage={overall.percentage}
                    attended={overall.totalAttended}
                    held={overall.totalHeld}
                    size={232}
                    strokeWidth={11}
                    label="Attendance"
                    sublabel="Target 75%"
                  />
                  <View style={styles.stats}>
                    {[
                      { label: 'Held', value: overall.totalHeld },
                      { label: 'Attended', value: overall.totalAttended },
                      { label: 'Missed', value: overall.totalHeld - overall.totalAttended },
                    ].map(stat => (
                      <View style={styles.stat} key={stat.label}>
                        <Text style={styles.value}>{stat.value}</Text>
                        <Text style={styles.caption}>{stat.label}</Text>
                      </View>
                    ))}
                  </View>
                </View>
                {overall.totalHeld > 0 && (
                  <View style={[styles.meter, !overall.isEligible && styles.recovery]}>
                    <Text style={styles.number}>
                      {overall.isEligible ? overall.safeBunks : overall.classesNeeded}
                    </Text>
                    <Text style={styles.advice}>
                      {overall.isEligible
                        ? (overall.safeBunks === 1 ? 'class you can safely skip' : 'classes you can safely skip')
                        : (overall.classesNeeded === 1 ? 'more class to reach 75%' : 'more classes to reach 75%')}
                    </Text>
                  </View>
                )}
              </>
            )}
            <View style={styles.section}>
              <Text style={styles.heading}>Subjects</Text>
              <Text style={styles.caption}>Lowest attendance first</Text>
            </View>
            {subjectData.map(subject => (
              <SubjectRow
                key={subject.subjectId}
                subjectName={subject.subjectName}
                percentage={subject.percentage}
                safeBunks={subject.safeBunks}
                classesNeeded={subject.classesNeeded}
                held={subject.held}
                attended={subject.attended}
                onPress={() => handleOpenSubject(subject.subjectId)}
              />
            ))}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.dark.bg },
  header: { paddingHorizontal: 20, paddingBottom: 12 },
  title: { color: Colors.dark.text, fontSize: 42, fontWeight: '800', letterSpacing: -2 },
  dot: { color: Colors.brand },
  toggle: {
    marginTop: 18, flexDirection: 'row', backgroundColor: Colors.dark.bgCard,
    borderRadius: 28, padding: 4,
  },
  option: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 44, borderRadius: 24 },
  selected: { backgroundColor: Colors.dark.text },
  optionLabel: { fontSize: 15, fontWeight: '600', color: Colors.dark.textSecondary },
  selectedLabel: { color: Colors.dark.bg },
  content: { paddingHorizontal: 20, paddingBottom: 32 },
  overview: { alignItems: 'center', paddingVertical: 14 },
  stats: { flexDirection: 'row', marginTop: 18, marginBottom: 6 },
  stat: { flex: 1, alignItems: 'center', gap: 3 },
  value: { fontWeight: '700', fontSize: 26, letterSpacing: -1, color: Colors.dark.text },
  caption: { fontSize: 13, color: Colors.dark.textSecondary },
  meter: {
    flexDirection: 'row', alignItems: 'center', gap: 18, borderRadius: 22, paddingHorizontal: 22,
    paddingVertical: 12, backgroundColor: Colors.success,
  },
  recovery: { backgroundColor: Colors.brand },
  number: { color: Colors.dark.bg, fontWeight: '800', fontSize: 44, letterSpacing: -2 },
  advice: { flex: 1, color: Colors.dark.bg, fontWeight: '600', fontSize: 17, letterSpacing: -0.4 },
  section: {
    flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', gap: 6,
    justifyContent: 'space-between', paddingTop: 18, paddingBottom: 4,
  },
  heading: { color: Colors.dark.text, fontWeight: '700', fontSize: 22, letterSpacing: -0.8 },
});
