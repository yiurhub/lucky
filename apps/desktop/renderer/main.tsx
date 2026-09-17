import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import luckyIcon from '@renderer/brand';
import { StoresProvider } from '@renderer/core/stores';
import { applyDshTheme, connectDshThemeBridge } from '@renderer/ui/theme';
import './dsh-theme.css';
import './style.css';
import './ui/generative-ui/gu.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 5000, retry: 1 } },
});

// live2dcubismcore is imported (as a side-effect) inside renderer/live2d/stage.ts
// so non-pet windows (console, ask, flyout, bubbles) don't pay for
// the Cubism WASM on every window boot.

const params = new URLSearchParams(window.location.search);
const winName = params.get('window') ?? '';
// Stamp the html element so per-window CSS (pointer-events, user-select)
// can target this document. The pet window leaves it blank so the global
// passthrough `pointer-events: none` applies; secondary windows opt back in
// via html[data-window='<name>'] rules.
document.documentElement.dataset.window = winName;
// Apply the dsh theme mode (light/dark) first — ensures the correct token
// cascade is active before any component paints.  The theme is shared
// across all windows via localStorage.
applyDshTheme();
// Connect the dsh theme token bridge — receives community theme plugin
// overrides from the agents window and applies them locally.
connectDshThemeBridge();

// Live cross-window theme sync: a theme selected in the console writes the
// shared theme localStorage keys; every other window re-applies on the
// storage event so theme CSS follows without a restart.
window.addEventListener('storage', (e) => {
  // dsh theme key changed — re-apply the theme
  if (e.key === 'dsh:theme-mode') {
    applyDshTheme();
  }
});

const target = document.getElementById('app');
if (!target) throw new Error('#app not found');

if (winName === 'console') {
  // Console (settings) window — frameless with the shared standard titlebar.
  // style-console.css is console-only (persona/home/card styles).
  void Promise.all([
    import('@renderer/ui/window/settings'),
    import('@renderer/ui/primitives'),
    import('./ui/settings/general-panel'),
    import('./style-console.css'),
    import('./style-console-panels.css'),
  ]).then(([{ Settings }, { Titlebar }]) => {
    createRoot(target).render(
      <StoresProvider>
        <QueryClientProvider client={queryClient}>
          <div className="console-lucky">
            <Titlebar
              variant="standard"
              title="Lucky Live2D"
              icon={<img src={luckyIcon} alt="Lucky" draggable={false} />}
            />
            <div className="console-lucky-body">
              <Settings />
            </div>
          </div>
        </QueryClientProvider>
      </StoresProvider>
    );
  });
} else if (winName === 'agents') {
  // Agents window — shared standard titlebar + the dsh web UI in an iframe
  // (frameless chrome, same shell as the console window).
  void Promise.all([
    import('@renderer/ui/window/agents-shell'),
    import('@renderer/ui/primitives'),
    import('./style-console.css'),
  ]).then(([{ AgentsShell }]) => {
    createRoot(target).render(
      <StoresProvider>
        <QueryClientProvider client={queryClient}>
          <AgentsShell />
        </QueryClientProvider>
      </StoresProvider>
    );
  });
} else if (winName === 'flyout') {
  // Self-contained — no StoresProvider. The persona flyout reads personas
  // via IPC; the TTS flyout gets its initial state via the 'flyout:init'
  // event. Keeps the flyout window light (no Live2D store boot).
  const kind = params.get('kind') ?? '';
  void Promise.all([import('@renderer/ui/flyout/flyout'), import('./style-console.css')]).then(([{ FlyoutRoot }]) => {
    createRoot(target).render(<FlyoutRoot kind={kind} />);
  });
} else if (winName === 'ask') {
  void import('@renderer/ui/window/ask-window').then(({ AskWindow }) => {
    createRoot(target).render(<AskWindow />);
  });
} else if (winName === 'approval') {
  void import('@renderer/ui/window/approval-window').then(({ ApprovalWindow }) => {
    createRoot(target).render(<ApprovalWindow />);
  });
} else if (winName === 'bubbles') {
  // Fed entirely by IPC events (bubble:messages / bubble:anchor) from the
  // pet window via the main process. Paints chat bubbles over the desktop,
  // outside the pet's small rect.
  void import('@renderer/ui/components/bubble-overlay').then(({ BubbleOverlay }) => {
    createRoot(target).render(<BubbleOverlay />);
  });
} else {
  // Pet window.
  void import('@renderer/app').then(({ default: App }) => {
    createRoot(target).render(
      <StoresProvider>
        <App />
      </StoresProvider>
    );
  });
}
