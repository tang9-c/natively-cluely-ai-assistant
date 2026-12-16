import { expect, type Page } from '@playwright/test';

export async function openOverlay(page: Page) {
  await page.addInitScript(() => {
    const listeners = new Map<string, Set<(data: unknown) => void>>();
    const calls: unknown[][] = [];
    const results: Record<string, unknown> = {
      getThemeMode: { resolved: 'dark' },
      getMeetingActive: true,
      getSttProvider: 'local',
      getActionButtonMode: 'recap',
      getKeybinds: [],
      modesGetAll: [],
      listDynamicActions: { success: true, actions: [] },
      generateWhatToSay: { success: true, answer: 'ok' },
    };
    const emit = (name: string, data: unknown) => {
      listeners.get(name)?.forEach(fn => fn(data));
    };
    const electronAPI = new Proxy({}, {
      get(_, key: string) {
        if (key === 'platform') return 'darwin';
        if (key.startsWith('on')) return (fn: (data: unknown) => void) => {
          const handlers = listeners.get(key) ?? new Set();
          listeners.set(key, handlers);
          handlers.add(fn);
          return () => handlers.delete(fn);
        };
        return async (...args: unknown[]) => {
          calls.push([key, ...args]);
          return results[key];
        };
      },
    });
    Object.assign(window, { electronAPI, overlayTest: { calls, emit, results } });
  });
  await page.goto('http://localhost:5180/?window=overlay');
  await expect(page.getByText('该说什么？', { exact: true })).toBeVisible();
}

declare global {
  interface Window {
    overlayTest: {
      calls: unknown[][];
      emit(name: string, data: unknown): void;
      results: Record<string, unknown>;
    };
  }
}
