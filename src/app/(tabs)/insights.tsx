/**
 * The 75 Project — Insights Screen (The Bunk Meter)
 * Shows aggregate or per-subject attendance stats
 */

import React, { useState, useRef, useCallback } from 'react';
import {
  ActivityIndicator,
  Alert,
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
import { setCalculationMode } from '@/database/queries';
import { loadAttendanceSnapshot, type AggregateResult, type SubjectResult } from '@/database/calculations';
import { useToday } from '@/hooks/useToday';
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
  const [failed, setFailed] = useState(false);
  const [savingMode, setSavingMode] = useState(false);
  const scroll = useRef<ScrollView>(null);
  const request = useRef(0);
  const today = useToday();

  const loadData = useCallback(async () => {
    const id = ++request.current;
    setFailed(false);
    try {
      const { prefs, report } = await loadAttendanceSnapshot(db);
      if (id !== request.current) return;
      setMode(prefs.calculation_mode);
      setSubjectData(prefs.semester_start ? report.subjectResults : []);
      setAggregateData(report.aggregate);
    } catch {
      if (id === request.current) setFailed(true);
    }
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      void loadData();
      return () => { request.current++; };
    }, [loadData, today])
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
    if (nextMode === mode || savingMode) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSavingMode(true);
    try {
      await setCalculationMode(db, nextMode);
      setMode(nextMode);
      scroll.current?.scrollTo({ y: 0, animated: false });
    } catch {
      Alert.alert('Couldn’t save your attendance mode', 'Please try again.');
    } finally {
      setSavingMode(false);
    }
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
                disabled={savingMode || !aggregateData || failed || refreshing}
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
        ref={scroll}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl enabled={!savingMode} refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.brand} />
        }
      >
        {failed ? (
          <EmptyState icon="alert-circle-outline" title="Couldn’t load Insights" subtitle="Pull down to try again." />
        ) : !aggregateData ? (
          <ActivityIndicator style={styles.overview} color={Colors.brand} accessibilityLabel="Loading attendance" />
        ) : !subjectData.length ? (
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
                        <Text style={styles.value} numberOfLines={1} adjustsFontSizeToFit>{stat.value}</Text>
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
  stats: { flexDirection: 'row', gap: 8, marginTop: 16 },
  stat: {
    flex: 1, alignItems: 'center', gap: 3, backgroundColor: Colors.dark.bgCard,
    borderRadius: 16, paddingVertical: 12, borderWidth: 1, borderColor: Colors.dark.border,
  },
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
