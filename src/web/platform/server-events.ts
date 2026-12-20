import { eventHeartbeatMs } from '../../shared/changes';
import { launcherUpdateSchema, type LauncherUpdate } from '../../shared/launcher-update';

// A sleeping host can leave EventSource OPEN indefinitely. Replace a silent socket,
// including a replacement which never receives its HTTP response headers.
export function observeServerEvents(opened: () => void, disconnected: () => void, changed: (event: MessageEvent) => void,
  launcherUpdate: (update: LauncherUpdate | null) => void) {
  let events: EventSource;
  let deadline: ReturnType<typeof setTimeout>;
  function armDeadline() {
    clearTimeout(deadline);
    deadline = setTimeout(() => {
      events.close();
      disconnected();
      connect();
    }, eventHeartbeatMs + 8_000);
  }
  function connect() {
    events = new EventSource('/api/events');
    // The replacement server may have been started without the Windows launcher.
    events.onopen = () => { armDeadline(); launcherUpdate(null); opened(); };
    events.onmessage = event => { armDeadline(); changed(event); };
    events.addEventListener('heartbeat', armDeadline);
    events.addEventListener('launcher-update', (event: MessageEvent<string>) => {
      armDeadline();
      try { launcherUpdate(launcherUpdateSchema.parse(JSON.parse(event.data))); }
      catch { launcherUpdate(null); }
    });
    events.onerror = disconnected;
    armDeadline();
  }
  connect();
  return () => {
    clearTimeout(deadline);
    events.close();
    launcherUpdate(null);
  };
}
