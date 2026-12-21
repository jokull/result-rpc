/**
 * The tests run on happy-dom (see tests/support/dom.mjs), whose navigator is
 * always online. The connectivity arc (offline -> paused -> online -> resume)
 * needs a switchable `navigator.onLine` and the browser's offline/online
 * events. Import this module first.
 */
const netState = { online: true };

Object.defineProperty(globalThis.navigator, "onLine", {
  get: () => netState.online,
  configurable: true,
});

function broadcast(type: "offline" | "online"): void {
  globalThis.dispatchEvent(new Event(type));
}

export function goOffline(): void {
  netState.online = false;
  broadcast("offline");
}

export function goOnline(): void {
  netState.online = true;
  broadcast("online");
}

export function isSimulatedOnline(): boolean {
  return netState.online;
}
