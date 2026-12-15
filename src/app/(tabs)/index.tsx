/**
 * The 75 Project — Today Dashboard
 * Daily attendance marking with date selector for past dates
 */

import React, { useState, useCallback, useRef } from 'react';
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
import { getDayOfWeek, formatDate, formatDateDisplay, getDatesFromStart, getEffectiveEndDateStr, isToday, parseDate } from '@/utils/dateHelpers';
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';
import { Spacing, BorderRadius } from '@/theme/spacing';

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
  const dates = getDatesFromStart(prefs?.semester_start || todayStr, prefs?.semester_end, todayStr);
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
      {/* Header */}
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 20) + Spacing.sm }]}>
        <View style={styles.headerTop}>
          <View style={styles.brandRow}>
            <Logo size={32} />
            <Text style={styles.headerTitle}>The 75 Project</Text>
          </View>
          {!isViewingToday && (
            <TouchableOpacity style={styles.jumpTodayButton} onPress={handleJumpToToday}>
              <Ionicons name="today-outline" size={14} color={Colors.amber} />
              <Text style={styles.jumpTodayText}>Today</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Date Selector */}
        <ScrollView
          ref={dateScrollerRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.dateScroller}
          contentContainerStyle={styles.dateScrollerContent}
          onContentSizeChange={() => {
            if (!didInitialScrollRef.current && dates.length > 0) {
              didInitialScrollRef.current = true;
              dateScrollerRef.current?.scrollToEnd({ animated: false });
            }
          }}
        >
          {dates.map((date, index) => {
            const isSelected = formatDate(date) === formatDate(selectedDate);
            const isTodayDate = isToday(date);
            const dayStr = getDayOfWeek(date);
            const isSun = dayStr === 'Sunday';

            return (
              <TouchableOpacity
                key={index}
                style={[
                  styles.dateChip,
                  isSelected && styles.dateChipSelected,
                  isSun && styles.dateChipSunday,
                ]}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  setSelectedDate(date);
                }}
              >
                <Text style={[
                  styles.dateChipDay,
                  isSelected && styles.dateChipDaySelected,
                ]}>
                  {dayStr.slice(0, 3)}
                </Text>
                <Text style={[
                  styles.dateChipNum,
                  isSelected && styles.dateChipNumSelected,
                ]}>
                  {date.getDate()}
                </Text>
                {isTodayDate && <View style={[styles.todayDot, isSelected && styles.todayDotSelected]} />}
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* Day Header */}
        <View style={styles.dayHeader}>
          <Text style={styles.dayTitle}>
            {isToday(selectedDate) ? 'Today' : formatDateDisplay(selectedDate)}
          </Text>
          {!isSunday && totalClasses > 0 && (
            <View style={styles.statsChips}>
              <View style={[styles.statChip, { backgroundColor: Colors.successBg }]}>
                <Text style={[styles.statChipText, { color: Colors.success }]}>{presentCount} present</Text>
              </View>
              {absentCount > 0 && (
                <View style={[styles.statChip, { backgroundColor: Colors.dangerBg }]}>
                  <Text style={[styles.statChipText, { color: Colors.danger }]}>{absentCount} absent</Text>
                </View>
              )}
            </View>
          )}
        </View>
      </View>

      {/* Period Cards */}
      <ScrollView
        style={styles.cardsList}
        contentContainerStyle={styles.cardsListContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={Colors.rose} />
        }
      >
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
  container: {
    flex: 1,
    backgroundColor: Colors.dark.bg,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    paddingVertical: Spacing['4xl'],
  },
  header: {
    paddingBottom: Spacing.base,
    backgroundColor: Colors.dark.bgElevated,
    borderBottomWidth: 1,
    borderBottomColor: Colors.dark.border,
  },
  headerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.xl,
    marginBottom: Spacing.base,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
  },
  jumpTodayButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 5,
    paddingHorizontal: Spacing.md,
    borderRadius: BorderRadius.full,
    backgroundColor: Colors.warningBg,
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.35)',
  },
  jumpTodayText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.semibold,
    color: Colors.amber,
  },
  headerTitle: {
    fontSize: Typography.size.lg,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.text,
  },
  dateScroller: {
    marginBottom: Spacing.base,
  },
  dateScrollerContent: {
    paddingHorizontal: Spacing.xl,
    gap: Spacing.sm,
  },
  dateChip: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 48,
    height: 64,
    borderRadius: BorderRadius.md,
    backgroundColor: Colors.dark.bgCard,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  dateChipSelected: {
    backgroundColor: Colors.rose,
    borderColor: Colors.rose,
  },
  dateChipSunday: {
    opacity: 0.4,
  },
  dateChipDay: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
    marginBottom: 2,
  },
  dateChipDaySelected: {
    color: 'rgba(255,255,255,0.8)',
  },
  dateChipNum: {
    fontSize: Typography.size.md,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.text,
  },
  dateChipNumSelected: {
    color: '#fff',
  },
  todayDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: Colors.rose,
    marginTop: 3,
  },
  todayDotSelected: {
    backgroundColor: '#fff',
  },
  dayHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.xl,
  },
  dayTitle: {
    fontSize: Typography.size.md,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
  },
  statsChips: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  statChip: {
    paddingVertical: 3,
    paddingHorizontal: Spacing.sm,
    borderRadius: BorderRadius.sm,
  },
  statChipText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.medium,
  },
  cardsList: {
    flex: 1,
  },
  cardsListContent: {
    padding: Spacing.xl,
    paddingBottom: Spacing['4xl'],
  },
});
