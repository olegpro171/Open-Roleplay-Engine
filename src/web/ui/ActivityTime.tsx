import { useEffect, useId, useMemo, useState } from 'react';
import { locale, t, useLocale } from '../localization/localization';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

export function useActivityFormats() {
  useLocale();
  const language = locale();
  return useMemo(() => ({
    date: new Intl.DateTimeFormat(language, { dateStyle: 'medium' }),
    clock: new Intl.DateTimeFormat(language, { timeStyle: 'short' }),
    exact: new Intl.DateTimeFormat(language, { dateStyle: 'long', timeStyle: 'medium' }),
  }), [language]);
}

export function ActivityTime({ timestamp, messageTime, dateFormat, details, labelKey = 'libraries.chat_last_message' }: {
  labelKey?: 'libraries.chat_last_message' | 'guidance.updated_at';
  timestamp: string;
  messageTime: number;
  dateFormat: Intl.DateTimeFormat;
  details?: { clock: Intl.DateTimeFormat; exact: Intl.DateTimeFormat };
}) {
  useLocale();
  const detailId = useId();
  const [now, setNow] = useState(Date.now);
  const elapsed = now - messageTime;
  const today = new Date(now);
  const midnight = (offset: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset).getTime();
  const exactDate = dateFormat.format(messageTime);
  let displayedDate = exactDate;
  let nextRefresh: number | null = null;

  if (elapsed < 0) {
    nextRefresh = Math.min(-elapsed, day);
  } else if (elapsed < day && (!details || elapsed < hour || messageTime >= midnight(0))) {
    const unit = elapsed < hour ? minute : hour;
    const count = Math.floor(elapsed / unit);
    displayedDate = count === 0
      ? t('libraries.chat_activity_less_than_a_minute_ago')
      : t(unit === minute ? 'libraries.chat_activity_minutes_ago' : 'libraries.chat_activity_hours_ago', { count });
    nextRefresh = unit - elapsed % unit;
    // The detailed view switches to a local clock time at midnight, keeping sub-hour ages in minutes.
    if (details && elapsed >= hour) nextRefresh = Math.min(nextRefresh, midnight(1) - now);
  } else if (messageTime >= midnight(-1)) {
    if (messageTime < midnight(0)) {
      displayedDate = details
        ? t('branches.yesterday_at', { time: details.clock.format(messageTime) })
        : t('libraries.chat_activity_yesterday');
    }
    nextRefresh = midnight(1) - now;
  }

  useEffect(() => {
    if (nextRefresh === null) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, now + nextRefresh - Date.now()));
    return () => window.clearTimeout(timer);
  }, [now, nextRefresh]);

  const label = t(labelKey, { date: displayedDate });
  const title = t(labelKey, { date: details ? details.exact.format(messageTime) : exactDate });
  if (!details) return <time className="chat-card-activity" dateTime={timestamp} aria-label={label} title={title}>{displayedDate}</time>;
  return <>
    <button className="quiet chat-card-activity" type="button" popoverTarget={detailId} aria-label={label} title={title}>
      <time dateTime={timestamp}>{displayedDate}</time>
    </button>
    <span popover="auto" id={detailId} className="activity-detail">{title}</span>
  </>;
}
