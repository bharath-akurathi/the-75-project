import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import TodayScreen from './app/(tabs)';
import InsightsScreen from './app/(tabs)/insights';
import { setCalculationMode, setException } from './database/queries';
import { loadAttendanceSnapshot } from './database/calculations';

const mockDb = {};
const mockPush = jest.fn();

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 24, bottom: 16 }) }));
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb]),
}));
jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('./components/AttendanceRing', () => ({ AttendanceRing: () => null }));
jest.mock('./database/queries', () => ({
  getPreferences: async () => ({ semester_start: '2026-07-01' }),
  getExamPeriods: async () => [],
  getSlotsForDay: async () => [
    { id: 1, period_num: 1, subject_id: 7, subject_name: 'Networks', subject_type: 'theory' },
  ],
  getExceptionsForDate: async () => [],
  setException: jest.fn(),
  setCalculationMode: jest.fn(),
}));
jest.mock('./database/calculations', () => ({
  ...jest.requireActual('./database/calculations'),
  loadAttendanceSnapshot: jest.fn(async () => ({
    prefs: { semester_start: '2026-07-01', calculation_mode: 'aggregate' },
    report: {
      aggregate: { totalHeld: 2, totalAttended: 2, isEligible: true, safeBunks: 0 },
      subjectResults: [{
        subjectId: 7, subjectName: 'Networks', held: 2, attended: 2,
        percentage: 100, safeBunks: 0, classesNeeded: 0,
      }],
    },
  })),
}));

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 11, 17, 23, 59, 59));
});

afterEach(() => { jest.useRealTimers(); });

test('midnight advances Today and marks a class on the new date', async () => {
  const ui = await render(<TodayScreen />);
  ui.getByText('Dec 17');
  await act(async () => { jest.advanceTimersByTime(1100); });
  ui.getByText('Dec 18');
  await fireEvent.press(ui.getByText('Absent'));
  expect(setException).toHaveBeenCalledWith(mockDb, '2026-12-18', 1, 7, 'absent');
});

test('midnight preserves a selected historical date until jumping back to Today', async () => {
  const ui = await render(<TodayScreen />);
  await fireEvent.press(ui.getByLabelText('Wed, Dec 16'));
  await act(async () => { jest.advanceTimersByTime(1100); });
  ui.getByText('Dec 16');
  await fireEvent.press(ui.getByText('Today'));
  ui.getByText('Dec 18');
});

test('Insights switches views from one report and opens the selected subject', async () => {
  const ui = await render(<InsightsScreen />);
  ui.getByText('Held');
  await fireEvent.press(ui.getByText('By subject'));
  expect(ui.queryByText('Held')).toBeNull();
  expect(setCalculationMode).toHaveBeenCalledWith(mockDb, 'per_subject');
  await fireEvent.press(ui.getByText('Networks'));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/manage-subjects', params: { subjectId: '7' } });
  await fireEvent.press(ui.getByText('Overall'));
  ui.getByText('Held');
  expect(loadAttendanceSnapshot).toHaveBeenCalledTimes(1);
});
