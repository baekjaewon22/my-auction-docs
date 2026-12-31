import { useEffect, useRef } from 'react';
import type { IntroductionPage } from '../../shared/introduction-views';
import { configuredRuntimeOrigin } from '../lib/runtimeUrl';

export function useIntroductionView(page: IntroductionPage) {
  const eventId = useRef<string | null>(null);
  useEffect(() => {
    // This endpoint counts same-origin website visits, not packaged app views.
    if (configuredRuntimeOrigin()) return;
    let sent = false;
    const record = () => {
      if (sent || document.visibilityState !== 'visible') return;
      sent = true;
      eventId.current ||= crypto.randomUUID();
      // Preserve the ID across StrictMode effects and a retry, without identifying a visitor.
      const body = JSON.stringify({ page, eventId: eventId.current });
      const send = () => fetch('/api/introduction-views/view', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true, credentials: 'omit' });
      void send().then(r => { if (r.status >= 500) return send(); }).catch(() => send().catch(() => undefined));
    };
    record();
    document.addEventListener('visibilitychange', record);
    return () => document.removeEventListener('visibilitychange', record);
  }, [page]);
}
