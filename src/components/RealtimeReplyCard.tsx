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

// Sample the actual text lines, not the card padding or the surrounding overlay.
function textCovered(node: HTMLElement): boolean {
  const range = document.createRange();
  range.selectNodeContents(node);
  const lines = range.getClientRects();
  if (!lines.length) return true;
  for (const line of Array.from(lines)) {
    const y = line.top + line.height / 2;
    for (const x of [line.left + 1, line.left + line.width / 2, line.right - 1]) {
      if (!node.contains(document.elementFromPoint(x,y))) return true;
    }
  }
  return false;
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
    let observer: MutationObserver | undefined;
    let frame: number;
    const check = () => {
      const node = element.current;
      if (!node || !fullyReadable(node) || document.hidden || Date.now() >= card.expiresAt) return discard();
      if (textCovered(node)) {
        // Only wait while obscured. The main process retracts unconfirmed cards on expiry.
        observer ??= new MutationObserver(() => {
          observer?.disconnect();
          frame = requestAnimationFrame(check);
        });
        observer.observe(document.body, {subtree:true, childList:true, attributeFilter:['class','style','hidden']});
        return;
      }
      void window.electronAPI.ackRealtimeReply({ sessionGeneration, triggerId, version })
        .then(ok => { if (!ok) discard(); }, discard);
    };
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(check); });
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [card]);

  return card ? (
    <div ref={element} role="status" className="max-h-32 overflow-y-auto rounded-lg bg-status-info-bg px-3 py-2 text-sm text-status-info">
      {card.reply}
    </div>
  ) : null;
}
