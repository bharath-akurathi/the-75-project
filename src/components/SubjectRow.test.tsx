import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { SubjectRow } from './SubjectRow';

jest.mock('@expo/vector-icons/Ionicons', () => () => null);

const initial = {
  subjectName: 'DB/PLSQL Lab', attended: 2, held: 2, percentage: 100, safeBunks: 0, classesNeeded: 0,
};

test('subject card shows the attendance count and opens on tap', async () => {
  const onPress = jest.fn();
  const ui = await render(<SubjectRow {...initial} onPress={onPress} />);
  ui.getByText('2/2 attended');
  ui.getByText('100.00%');
  ui.getByText('No skips left');
  await fireEvent.press(ui.getByRole('button'));
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('an empty card shows one subtitle, hides counts and remains tappable', async () => {
  const onPress = jest.fn();
  const ui = await render(<SubjectRow {...initial} attended={0} held={0} percentage={0} onPress={onPress} />);
  expect(ui.getAllByText('No classes held')).toHaveLength(1);
  expect(ui.queryByText(/attended|skips|Need|%/)).toBeNull();
  await fireEvent.press(ui.getByText('No classes held'));
  expect(onPress).toHaveBeenCalledTimes(1);
});

test.each([
  [3, 4, 0, 0, 'No skips left', '75.00%'],
  [38, 51, -1, 1, 'Need 1 more', '74.51%'],
  [4, 4, 1, 0, 'Can skip 1', '100.00%'],
] as const)('long subject name with %i/%i attendance', async (attended, held, safeBunks, classesNeeded, badge, label) => {
  const subjectName = 'Advanced Computer Architecture and Parallel Computing Laboratory';
  const props = { subjectName, attended, held, percentage: attended / held * 100, safeBunks, classesNeeded };
  const ui = await render(<SubjectRow {...props} />);
  ui.getByText(badge);
  ui.getByText(label);
  expect(ui.getByText(subjectName).props.numberOfLines).toBe(2);
});
