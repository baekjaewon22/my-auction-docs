export const INTRODUCTION_PAGES = { company: '회사소개', services: '서비스 소개' } as const;
export type IntroductionPage = keyof typeof INTRODUCTION_PAGES;
export function validIntroductionEvent(value: unknown): value is { page: IntroductionPage; eventId: string } {
  if (!value || typeof value !== 'object') return false;
  const event = value as Record<string, unknown>;
  return (event.page === 'company' || event.page === 'services') && typeof event.eventId === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(event.eventId);
}
export function kstViewDate(now = Date.now()) { return new Date(now + 9 * 3600000).toISOString().slice(0, 10); }
export function validViewRange(from: string, to: string) {
  const date = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
  return date(from) && date(to) && from <= to && (Date.parse(to) - Date.parse(from)) / 86400000 < 366;
}
export interface IntroductionViewReport {
  from: string; to: string; firstDate: string | null;
  totals: { page: IntroductionPage; views: number }[];
  daily: { view_date: string; page: IntroductionPage; views: number }[];
}
