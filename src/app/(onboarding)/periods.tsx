/**
 * The 75 Project — Period Timings Screen (Onboarding Step 3)
 * Reuses the shared PeriodTimingsEditor component.
 */

import React, { useState } from 'react';
import { Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { SetupStep } from '@/components/SetupStep';
import {
  PeriodTimingsEditor,
  type EditablePeriodRow,
} from '@/components/PeriodTimingsEditor';
import { bulkInsertPeriodTimings } from '@/database/queries';
import { validatePeriodTimings } from '@/utils/dateHelpers';

const DEFAULT_TIMINGS: EditablePeriodRow[] = [
  { period_num: 1, start_time: '10:00', end_time: '11:30' },
  { period_num: 2, start_time: '11:30', end_time: '13:00' },
  { period_num: 3, start_time: '14:00', end_time: '15:30' },
  { period_num: 4, start_time: '15:30', end_time: '17:00' },
];

export default function PeriodsScreen() {
  const router = useRouter();
  const db = useSQLiteContext();
  const [periods, setPeriods] = useState<EditablePeriodRow[]>(DEFAULT_TIMINGS);

  const handleContinue = async () => {
    const validation = validatePeriodTimings(periods);
    if (!validation.valid) {
      Alert.alert('Invalid Period Timing', validation.error || 'Please check period times.');
      return;
    }

    await bulkInsertPeriodTimings(db, periods);
    router.push('/(onboarding)/timetable');
  };

  return (
    <SetupStep
      step={3}
      title="Class times"
      description="Use 24-hour time or native pickers. Adjust the suggested periods to match your day."
      onContinue={handleContinue}
    >
      <PeriodTimingsEditor periods={periods} onChange={setPeriods} />
    </SetupStep>
  );
}
