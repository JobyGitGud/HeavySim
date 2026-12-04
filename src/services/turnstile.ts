interface TurnstileApi {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: 'light' | 'dark' | 'auto';
      size?: 'normal' | 'compact' | 'flexible';
      callback?: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    }
  ): string;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const TURNSTILE_SCRIPT_SRC =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

let loadPromise: Promise<TurnstileApi | null> | null = null;

function loadTurnstileScript(): Promise<TurnstileApi | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (loadPromise) return loadPromise;

  loadPromise = new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_SRC}"]`
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(window.turnstile || null), { once: true });
      existing.addEventListener('error', () => resolve(null), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(window.turnstile || null);
    script.onerror = () => {
      loadPromise = null;
      resolve(null);
    };
    document.head.appendChild(script);
  });

  return loadPromise;
}

export interface TurnstileHandle {
  reset(): void;
  destroy(): void;
}

export async function mountTurnstileWidget(
  container: HTMLElement,
  siteKey: string,
  callbacks: {
    onToken: (token: string) => void;
    onClear: () => void;
  }
): Promise<TurnstileHandle | null> {
  const api = await loadTurnstileScript();
  if (!api || !container.isConnected) return null;
  container.innerHTML = '';
  const widgetId = api.render(container, {
    sitekey: siteKey,
    theme: 'dark',
    size: 'flexible',
    callback: (token) => callbacks.onToken(token),
    'expired-callback': () => callbacks.onClear(),
    'error-callback': () => callbacks.onClear(),
  });
  return {
    reset() {
      try {
        callbacks.onClear();
        api.reset(widgetId);
      } catch {
        void 0;
      }
    },
    destroy() {
      try {
        api.remove(widgetId);
      } catch {
        void 0;
      }
    },
  };
}
