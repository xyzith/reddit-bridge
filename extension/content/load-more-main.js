(() => {
  const METHODS = ['load', 'fetchContent', 'loadContent', 'triggerLoad', 'requestUpdate'];

  function protoMethods(el) {
    const names = new Set();
    for (let p = Object.getPrototypeOf(el); p && p !== HTMLElement.prototype; p = Object.getPrototypeOf(p)) {
      for (const n of Object.getOwnPropertyNames(p)) {
        try { if (typeof el[n] === 'function' && n !== 'constructor') names.add(n); } catch {}
      }
    }
    return [...names].slice(0, 40).join(',');
  }

  window.addEventListener('reddit-bridge:load-more', () => {
    const el = document.querySelector('faceplate-partial[slot="load-after"]');
    let result = 'no-partial';
    if (el) {
      const method = METHODS.find((m) => typeof el[m] === 'function');
      if (method) {
        el[method]();
        result = `called:${method}`;
      } else {
        result = `unknown:${protoMethods(el)}`;
      }
    }
    document.documentElement.dataset.redditBridgeLoadMore = result;
  });
})();
