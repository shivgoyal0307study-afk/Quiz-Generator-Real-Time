import { useCallback, useEffect, useRef, useState } from 'react';

interface UseAntiCheatOptions {
  enabled: boolean;
  warningOpen: boolean;
  isForfeited: boolean;
  onViolation: (reason: string) => void;
}

const DEBOUNCE_MS = 1600;
const SIDE_PANEL_DROP_RATIO = 0.18;
const SIDE_PANEL_DROP_PX = 180;

export function useAntiCheat({
  enabled,
  warningOpen,
  isForfeited,
  onViolation,
}: UseAntiCheatOptions) {
  const [blockedNotice, setBlockedNotice] = useState<string | null>(null);
  const lastStrikeAtRef = useRef<number>(0);
  const baselineWidthRef = useRef<number>(typeof window !== 'undefined' ? window.innerWidth : 0);
  const wasFullscreenRef = useRef<boolean>(false);
  const suppressingRef = useRef<boolean>(false);
  const onViolationRef = useRef(onViolation);
  onViolationRef.current = onViolation;

  const showBlockedNotice = useCallback((msg: string) => {
    setBlockedNotice(msg);
    window.setTimeout(() => {
      setBlockedNotice((prev) => (prev === msg ? null : prev));
    }, 2400);
  }, []);

  const triggerViolation = useCallback(
    (reason: string) => {
      if (!enabled || warningOpen || isForfeited || suppressingRef.current) return;
      const now = Date.now();
      if (now - lastStrikeAtRef.current < DEBOUNCE_MS) return;
      lastStrikeAtRef.current = now;
      onViolationRef.current(reason);
    },
    [enabled, warningOpen, isForfeited],
  );

  // Establish baseline width when monitoring turns on
  useEffect(() => {
    if (enabled && !isForfeited) {
      baselineWidthRef.current = Math.max(baselineWidthRef.current, window.innerWidth);
      wasFullscreenRef.current = Boolean(document.fullscreenElement);
    }
  }, [enabled, isForfeited]);

  const requestFullscreenSafe = useCallback(async () => {
    suppressingRef.current = true;
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        wasFullscreenRef.current = true;
      }
      baselineWidthRef.current = window.innerWidth;
    } catch {
      // Browser or iframe may deny fullscreen; focus/visibility/resize guards stay active.
    } finally {
      window.setTimeout(() => {
        suppressingRef.current = false;
      }, 600);
    }
  }, []);

  const rearmBaseline = useCallback(() => {
    suppressingRef.current = true;
    baselineWidthRef.current = window.innerWidth;
    wasFullscreenRef.current = Boolean(document.fullscreenElement);
    window.setTimeout(() => {
      suppressingRef.current = false;
    }, 500);
  }, []);

  useEffect(() => {
    if (!enabled || isForfeited) return;

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        triggerViolation('Tab switch or browser minimized');
      }
    };

    const handleBlur = () => {
      // Slight delay lets fullscreen transition settle without false-positive strike
      window.setTimeout(() => {
        if (!document.hasFocus()) {
          triggerViolation('Window lost focus (external app or side AI)');
        }
      }, 150);
    };

    const handleFullscreenChange = () => {
      const isNowFullscreen = Boolean(document.fullscreenElement);
      if (wasFullscreenRef.current && !isNowFullscreen) {
        wasFullscreenRef.current = false;
        triggerViolation('Fullscreen mode exited during quiz');
      } else if (isNowFullscreen) {
        wasFullscreenRef.current = true;
        baselineWidthRef.current = window.innerWidth;
      }
    };

    const handleResize = () => {
      const currentWidth = window.innerWidth;
      const base = baselineWidthRef.current;
      if (base > 0 && currentWidth < base) {
        const dropPx = base - currentWidth;
        const dropRatio = dropPx / base;
        if (dropPx >= SIDE_PANEL_DROP_PX && dropRatio >= SIDE_PANEL_DROP_RATIO) {
          triggerViolation('Viewport narrowed sharply (side panel detected)');
        }
      } else if (currentWidth > base) {
        baselineWidthRef.current = currentWidth;
      }
    };

    const handleClipboardOrMenu = (e: Event) => {
      e.preventDefault();
      showBlockedNotice('Copy, paste, and right-click are disabled during live questions.');
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;

      const isDevTools =
        e.key === 'F12' ||
        (mod && e.shiftKey && (key === 'i' || key === 'j' || key === 'c')) ||
        (mod && key === 'u');

      if (isDevTools) {
        e.preventDefault();
        triggerViolation('Developer tools shortcut attempted');
        return;
      }

      if (mod && (key === 'c' || key === 'v' || key === 'x' || key === 'a')) {
        // Allow standard editing inside text inputs if any exist
        const target = e.target as HTMLElement | null;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
        e.preventDefault();
        showBlockedNotice('Clipboard shortcuts are disabled during live questions.');
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('blur', handleBlur);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    window.addEventListener('resize', handleResize);
    document.addEventListener('copy', handleClipboardOrMenu);
    document.addEventListener('cut', handleClipboardOrMenu);
    document.addEventListener('paste', handleClipboardOrMenu);
    document.addEventListener('contextmenu', handleClipboardOrMenu);
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('blur', handleBlur);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('copy', handleClipboardOrMenu);
      document.removeEventListener('cut', handleClipboardOrMenu);
      document.removeEventListener('paste', handleClipboardOrMenu);
      document.removeEventListener('contextmenu', handleClipboardOrMenu);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [enabled, isForfeited, triggerViolation, showBlockedNotice]);

  return {
    blockedNotice,
    requestFullscreenSafe,
    rearmBaseline,
  };
}
