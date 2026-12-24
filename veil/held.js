// Registered only while sites are blocked. A page can still begin then: it was on its way when the VPN
// dropped, or needs no server (frames, blob:). It starts out knowing that calls and other requests the
// blocking rules don't reach have to wait. Runs in front of bridge.js or behind it. See holdPages() in background.js.
Object.defineProperty(self, 'alibiVeilHeld', { value: true });
if (Object.hasOwn(self, 'alibi')) self.alibi.ask('hold', true);
