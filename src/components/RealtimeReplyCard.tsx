import { useEffect, useRef, useState } from 'react';
import type { ReplyCard, ReplyKey } from '../../shared/realtimeReply';

function matches(card: ReplyKey | null, key: ReplyKey) {
  return card?.triggerId === key.triggerId && card.version === key.version &&
    card.sessionGeneration === key.sessionGeneration;
}

export function RealtimeReplyCard() {
  const [card, setCard] = useState<ReplyCard | null>(null);
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let pending: ReplyKey | null = null;
    const clear = () => { pending = null; setCard(null); };
    const off = window.electronAPI?.onRealtimeReply?.(event => {
      if (event.type === 'retract') {
        if (matches(pending, event.key)) clear();
      } else if (!document.hidden && !matches(pending, event.key)) {
        pending = event.key;
        setCard(null);
        void window.electronAPI.readRealtimeReply(event.key).then(next => {
          if (pending === event.key && next && matches(next, event.key) &&
              !document.hidden && Date.now() < next.expiresAt) setCard(next);
        }, () => { if (pending === event.key) clear(); });
      }
    });
    const reset = window.electronAPI?.onSessionReset?.(clear);
    document.addEventListener('visibilitychange', clear);
    return () => {
      pending = null;
      off?.();
      reset?.();
      document.removeEventListener('visibilitychange', clear);
    };
  }, []);

  useEffect(() => {
    if (!card) return;
    const { sessionGeneration, triggerId, version } = card;
    const discard = () => setCard(current => current === card ? null : current);
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const rect = element.current?.getBoundingClientRect();
        if (!rect?.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight ||
            document.hidden || Date.now() >= card.expiresAt) return discard();
        void window.electronAPI.ackRealtimeReply({ sessionGeneration, triggerId, version })
          .then(ok => { if (!ok) discard(); }, discard);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [card]);

  return card ? (
    <div ref={element} role="status" className="max-h-32 overflow-y-auto rounded-lg bg-status-info-bg px-3 py-2 text-sm text-status-info">
      {card.reply}
    </div>
  ) : null;
}
