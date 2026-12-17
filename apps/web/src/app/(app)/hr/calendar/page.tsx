import type { Metadata } from 'next';
import { CalendarView } from './calendar-view';

export const metadata: Metadata = { title: '일정' };

export default function CalendarPage() {
  return <CalendarView />;
}
