// DOMRect — sub-pixel, value-keyed offsets (same geometry => same offset)
function coverRects(K) {
  const { G, M, reader, keyed, hookMethod } = K;
  if (M.rects && G.DOMRect) {
    const DR = G.DOMRect.prototype;
    const setX = rGOPD(DR, 'x').set;
    const setY = rGOPD(DR, 'y').set;
    const setW = rGOPD(DR, 'width').set;
    const setH = rGOPD(DR, 'height').set;
    const getX = rGOPD(G.DOMRectReadOnly.prototype, 'x').get;
    const getY = rGOPD(G.DOMRectReadOnly.prototype, 'y').get;
    const getW = rGOPD(G.DOMRectReadOnly.prototype, 'width').get;
    const getH = rGOPD(G.DOMRectReadOnly.prototype, 'height').get;
    const off = (v, salt) => {
      if (!v) return v;
      const h = keyed(FOR_RECT, salt, (v * 1000) | 0);
      return v + ((h % 2001) - 1000) * 1e-6; // ±0.001px
    };
    function noiseRect(r) {
      rApply(setX, r, [off(rApply(getX, r, []), 0x11)]);
      rApply(setY, r, [off(rApply(getY, r, []), 0x22)]);
      rApply(setW, r, [off(rApply(getW, r, []), 0x33)]);
      rApply(setH, r, [off(rApply(getH, r, []), 0x44)]);
      return r;
    }
    const one = (self, args, orig) => noiseRect(rApply(orig, self, args));
    const count = reader('DOMRectList', 'length');
    const list = (self, args, orig) => {
      const l = rApply(orig, self, args);
      const n = count(l);
      for (let i = 0; i < n; i++) noiseRect(l[i]);
      return l;
    };
    for (const P of each([G.Element && G.Element.prototype, G.Range && G.Range.prototype])) {
      if (!P) continue;
      hookMethod(P, 'getBoundingClientRect', one);
      hookMethod(P, 'getClientRects', list);
    }
  }
}
