import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { formatDate } from '@/utils/dateHelpers';

/** Follow the local calendar across midnight, including while the phone is asleep. */
export function useToday() {
  const [today, setToday] = useState(() => formatDate(new Date()));

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      const now = new Date();
      setToday(formatDate(now));
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      timer = setTimeout(update, midnight.getTime() - now.getTime());
    };
    update();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') update();
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, []);

  return today;
}
