import { useEffect, useRef, useState } from 'react';
import type { ReplyCard, ReplyKey } from '../../shared/realtimeReply';

function matches(card: ReplyKey | null, key: ReplyKey) {
  return card?.triggerId === key.triggerId && card.version === key.version &&
    card.sessionGeneration === key.sessionGeneration;
}

export function fullyReadable(node: HTMLElement): boolean {
  const rect = node.getBoundingClientRect();
  if (!rect.width || !rect.height || rect.top < 0 || rect.left < 0 ||
      rect.right > innerWidth || rect.bottom > innerHeight ||
      node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight) return false;
  for (let current: HTMLElement | null = node; current; current = current.parentElement) {
    const style = getComputedStyle(current);
    if (style.visibility !== 'visible' || style.opacity === '0') return false;
    if (current === node || (style.overflowX === 'visible' && style.overflowY === 'visible')) continue;
    const bounds = current.getBoundingClientRect();
    if ((style.overflowX !== 'visible' && (rect.left < bounds.left || rect.right > bounds.right)) ||
        (style.overflowY !== 'visible' && (rect.top < bounds.top || rect.bottom > bounds.bottom))) return false;
  }
  return true;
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
    const node = element.current;
    if (!node) return;
    // Chromium checks painted occlusion, including click-through overlays.
    const options = { trackVisibility: true, delay: 100, threshold: 1 };
    const observer = new IntersectionObserver(entries => {
      const entry = entries.at(-1);
      if (!fullyReadable(node) || document.hidden || Date.now() >= card.expiresAt) return discard();
      if (!entry || !('isVisible' in entry) || !entry.isVisible || entry.intersectionRatio < 1) return;
      observer.disconnect();
      void window.electronAPI.ackRealtimeReply({ sessionGeneration, triggerId, version })
        .then(ok => { if (!ok) discard(); }, discard);
    }, options);
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => observer.observe(node));
    });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [card]);

  return card ? (
    <div ref={element} role="status" className="max-h-32 overflow-y-auto rounded-lg bg-status-info-bg px-3 py-2 text-sm text-status-info">
      {card.reply}
    </div>
  ) : null;
}
