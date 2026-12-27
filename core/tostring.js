// Function.prototype.toString (stealth core) — always first.
function coverToString(K) {
  const { FP, api, hookMethod } = K;
  hookMethod(FP, 'toString', (self, args, orig) => {
    if (self !== null && (typeof self === 'function' || typeof self === 'object')) {
      const s = api.family.registries.find((texts) => wmGet(texts, self));
      if (s !== undefined) return s;
    }
    return rApply(orig, self, args);
  });
}
