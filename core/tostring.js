// Function.prototype.toString (stealth core) — always first.
function coverToString(K) {
  const { FP, api, hookMethod } = K;
  hookMethod(FP, 'toString', (self, args, orig) => {
    if (self !== null && (typeof self === 'function' || typeof self === 'object')) {
      const regs = api.family.registries;
      for (let i = 0; i < regs.length; i++) {
        const s = wmGet(regs[i], self);
        if (s !== undefined) return s;
      }
    }
    return rApply(orig, self, args);
  });
}
