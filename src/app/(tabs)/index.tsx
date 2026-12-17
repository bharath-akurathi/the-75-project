/**
 * The 75 Project — Today Dashboard
 * Daily attendance marking with date selector for past dates
 */

import React, { useState, useCallback, useRef, useMemo } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  RefreshControl,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';
import { useFocusEffect } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { getSlotsForDay, getExceptionsForDate, setException, removeException, getPreferences, getExamPeriods } from '@/database/queries';
import type { TimetableSlotWithSubject, DailyException, UserPreferences, ExamPeriod } from '@/database/queries';
import { PeriodCard, PeriodStatus } from '@/components/PeriodCard';
import { EmptyState } from '@/components/EmptyState';
import { Logo } from '@/components/Logo';
import { getDayOfWeek, formatDate, formatDateDisplay, getDatesFromStart, getEffectiveEndDateStr, isToday } from '@/utils/dateHelpers';
import { Colors } from '@/theme/colors';

export default function TodayScreen() {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const dateScrollerRef = useRef<ScrollView>(null);
  const didInitialScrollRef = useRef(false);
  const requestSeqRef = useRef(0);
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [loadedDateStr, setLoadedDateStr] = useState(() => formatDate(new Date()));
  const [slots, setSlots] = useState<TimetableSlotWithSubject[]>([]);
  const [exceptions, setExceptions] = useState<DailyException[]>([]);
  const [prefs, setPrefs] = useState<UserPreferences | null>(null);
  const [examPeriods, setExamPeriods] = useState<ExamPeriod[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const todayStr = formatDate(new Date());
  const dayOfWeek = getDayOfWeek(selectedDate);
  const dateStr = formatDate(selectedDate);
  const activeDateRef = useRef(dateStr);
  activeDateRef.current = dateStr;
  const isSunday = dayOfWeek === 'Sunday';
  const isViewingToday = isToday(selectedDate);
  const effectiveEndStr = getEffectiveEndDateStr(prefs?.semester_end, todayStr);
  const dates = useMemo(
    () => prefs ? getDatesFromStart(prefs.semester_start, prefs.semester_end, todayStr) : [],
    [prefs, todayStr]
  );
  const isOutsideWindow = Boolean(
    prefs &&
      (!prefs.semester_start ||
        dateStr < prefs.semester_start ||
        dateStr > effectiveEndStr)
  );
  const isDateSynced = loadedDateStr === dateStr;

  const isExamMode = examPeriods.some(ep => dateStr >= ep.start_date && dateStr <= ep.end_date);

  const loadData = useCallback(async () => {
    const requestId = ++requestSeqRef.current;
    const targetDateStr = dateStr;
    const targetDayOfWeek = dayOfWeek;
    const targetTodayStr = formatDate(new Date());

    const [p, eps] = await Promise.all([getPreferences(db), getExamPeriods(db)]);
    if (requestSeqRef.current !== requestId) return;

    setPrefs(p);
    setExamPeriods(eps);

    const targetEndStr = getEffectiveEndDateStr(p.semester_end, targetTodayStr);
    const targetOutside =
      !p.semester_start ||
      targetDateStr < p.semester_start ||
      targetDateStr > targetEndStr;
    const isCurrentExamMode = eps.some(
      ep => targetDateStr >= ep.start_date && targetDateStr <= ep.end_date
    );

    if (targetOutside || targetDayOfWeek === 'Sunday' || isCurrentExamMode) {
      setSlots([]);
      setExceptions([]);
      setLoadedDateStr(targetDateStr);
      return;
    }

    const [s, e] = await Promise.all([
      getSlotsForDay(db, targetDayOfWeek, targetDateStr),
      getExceptionsForDate(db, targetDateStr),
    ]);
    if (requestSeqRef.current !== requestId) return;

    setSlots(s);
    setExceptions(e);
    setLoadedDateStr(targetDateStr);
  }, [db, dayOfWeek, dateStr]);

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

  const getStatus = (slot: TimetableSlotWithSubject): PeriodStatus => {
    const exception = exceptions.find(
      e => e.period_num === slot.period_num && e.subject_id === slot.subject_id
    );
    if (exception) return exception.status as PeriodStatus;
    return 'present';
  };

  const handleStatusChange = async (slot: TimetableSlotWithSubject, newStatus: PeriodStatus) => {
    if (!isDateSynced || isOutsideWindow) return;
    const writeDate = loadedDateStr;
    const writeSeq = requestSeqRef.current;
    if (newStatus === 'present') {
      // Remove exception (default is present)
      await removeException(db, writeDate, slot.period_num, slot.subject_id);
    } else {
      await setException(db, writeDate, slot.period_num, slot.subject_id, newStatus);
    }
    if (activeDateRef.current !== writeDate || requestSeqRef.current !== writeSeq) {
      return;
    }
    await loadData();
  };

  const handleJumpToToday = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const target =
      prefs?.semester_start && todayStr > effectiveEndStr && dates.length > 0
        ? dates[dates.length - 1]
        : new Date();
    setSelectedDate(target);
    dateScrollerRef.current?.scrollToEnd({ animated: true });
  };

  // Match day header stats strictly to active slots for this date
  const totalClasses = isDateSynced ? slots.length : 0;
  let absentCount = 0;
  let presentCount = 0;
  if (isDateSynced) {
    for (const slot of slots) {
      const st = getStatus(slot);
      if (st === 'absent') absentCount++;
      else if (st === 'present') presentCount++;
    }
  }

  return (
    <View style={styles.container}>
      <ScrollView
        style={styles.cardsList}
        contentContainerStyle={styles.cardsListContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.brand} />
        }
      >
        <View style={[styles.header, { paddingTop: insets.top + 14 }]}>
          <View style={styles.masthead}>
            <View style={styles.wordmark}>
              <Logo size={32} />
              <Text style={styles.name}>The 75 Project</Text>
            </View>
            {!isViewingToday && dates.length > 0 && (
              <TouchableOpacity accessibilityRole="button" style={styles.jump} onPress={handleJumpToToday}>
                <Ionicons name="return-up-forward" size={16} color={Colors.brand} />
                <Text style={styles.jumpText}>{effectiveEndStr < todayStr ? 'Last day' : 'Today'}</Text>
              </TouchableOpacity>
            )}
          </View>
          <View style={styles.headline}>
            <Text style={styles.title} accessibilityRole="header">
              {isViewingToday ? 'Today' : dayOfWeek}<Text style={styles.dot}>.</Text>
            </Text>
            <Text style={styles.dateLabel}>{formatDateDisplay(selectedDate).split(', ')[1]}</Text>
          </View>

          <ScrollView
            ref={dateScrollerRef}
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.dates}
            onContentSizeChange={() => {
              if (prefs && !didInitialScrollRef.current && dates.length > 0) {
                didInitialScrollRef.current = true;
                dateScrollerRef.current?.scrollToEnd({ animated: false });
              }
            }}
          >
            {dates.map(date => {
              const selected = formatDate(date) === dateStr;
              return (
                <TouchableOpacity
                  key={formatDate(date)}
                  accessibilityRole="button"
                  accessibilityLabel={formatDateDisplay(date)}
                  accessibilityState={{ selected }}
                  style={[styles.chip, selected && styles.chipSelected]}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    setSelectedDate(date);
                  }}
                >
                  <Text style={[styles.weekday, selected && styles.selectedText]}>
                    {getDayOfWeek(date).slice(0, 3)}
                  </Text>
                  <Text style={[styles.dayNumber, selected && styles.selectedText]}>{date.getDate()}</Text>
                  {isToday(date) && <View style={[styles.todayMark, selected && styles.chipDark]} />}
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {totalClasses > 0 && (
            <View style={styles.summary}>
              <Text style={styles.schedule}>Schedule</Text>
              <View style={styles.counts}>
                <Text style={styles.count}>{presentCount} present</Text>
                {absentCount > 0 && <Text style={styles.absent}>{absentCount} absent</Text>}
                {totalClasses > presentCount + absentCount && (
                  <Text style={styles.count}>{totalClasses - presentCount - absentCount} cancelled</Text>
                )}
              </View>
            </View>
          )}
        </View>

        {!isDateSynced ? (
          <View style={styles.emptyContainer}>
            <EmptyState
              icon="hourglass-outline"
              title="Loading Schedule"
              subtitle="Loading classes for this date..."
            />
          </View>
        ) : isOutsideWindow ? (
          <View style={styles.emptyContainer}>
            <EmptyState
              icon="calendar-outline"
              title="Outside Semester Window"
              subtitle="This date falls outside your active semester dates."
            />
          </View>
        ) : isExamMode ? (
          <View style={styles.emptyContainer}>
            <EmptyState
              icon="alert-circle-outline"
              title="Exam Mode Active"
              subtitle="No attendance tracked during this phase. Focus on your exams!"
            />
          </View>
        ) : isSunday ? (
          <View style={styles.emptyContainer}>
            <EmptyState
              icon="calendar-clear-outline"
              title="It's Sunday!"
              subtitle="No classes scheduled for today. Enjoy your weekend."
            />
          </View>
        ) : slots.length === 0 ? (
          <View style={styles.emptyContainer}>
            <EmptyState
              icon="document-text-outline"
              title="No Classes"
              subtitle="You don't have any classes scheduled for this day."
            />
          </View>
        ) : (
          slots.map((slot) => (
            <PeriodCard
              key={`${slot.id}-${slot.period_num}`}
              periodNum={slot.period_num}
              endPeriodNum={slot.end_period_num}
              subjectName={slot.subject_name}
              subjectType={slot.subject_type}
              startTime={slot.start_time}
              endTime={slot.end_time}
              status={getStatus(slot)}
              disabled={!isDateSynced || isOutsideWindow}
              onStatusChange={(status) => handleStatusChange(slot, status)}
            />
          ))
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.dark.bg },
  header: { paddingBottom: 12 },
  masthead: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingLeft: 15, paddingRight: 22, minHeight: 44,
  },
  wordmark: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  name: { fontSize: 18, fontWeight: '700', color: Colors.dark.text, letterSpacing: -0.6 },
  jump: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 44 },
  jumpText: { color: Colors.brand, fontSize: 14, fontWeight: '600' },
  headline: {
    flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between',
    flexWrap: 'wrap', paddingHorizontal: 22, paddingTop: 8, paddingBottom: 18,
  },
  title: { color: Colors.dark.text, fontWeight: '800', fontSize: 44, letterSpacing: -2 },
  dot: { color: Colors.brand },
  dateLabel: { color: Colors.dark.textSecondary, fontSize: 17, fontWeight: '500' },
  dates: { flexGrow: 1, justifyContent: 'flex-end', paddingHorizontal: 20, gap: 6 },
  chip: {
    alignItems: 'center', justifyContent: 'center', minWidth: 46, minHeight: 70,
    paddingVertical: 12, paddingHorizontal: 5, borderRadius: 28, backgroundColor: Colors.dark.bgElevated,
  },
  chipSelected: { backgroundColor: Colors.brand },
  weekday: { color: Colors.dark.textMuted, fontSize: 12, fontWeight: '500' },
  dayNumber: { color: Colors.dark.text, marginTop: 3, fontSize: 19, fontWeight: '700' },
  selectedText: { color: Colors.dark.bg },
  todayMark: { position: 'absolute', bottom: 7, width: 4, height: 4, borderRadius: 2, backgroundColor: Colors.brand },
  chipDark: { backgroundColor: Colors.dark.bg },
  summary: {
    marginTop: 24, marginHorizontal: 22, flexDirection: 'row', alignItems: 'center',
    justifyContent: 'space-between', flexWrap: 'wrap', gap: 6,
  },
  schedule: { color: Colors.dark.text, fontSize: 19, fontWeight: '600', letterSpacing: -0.6 },
  counts: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  count: { fontSize: 13, color: Colors.dark.textSecondary },
  absent: { fontSize: 13, color: Colors.absent.text },
  cardsList: { flex: 1 },
  cardsListContent: { flexGrow: 1, paddingBottom: 32 },
  emptyContainer: { flex: 1, justifyContent: 'center' },
});
