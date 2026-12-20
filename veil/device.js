// Registered in front of bridge.js while Alibi changes the device: frames that have to wait for their
// values show a plain stand-in device until then, never the real one. See inject.js, "stand-in".
Object.defineProperty(self, 'alibiVeilDevice', { value: true });
