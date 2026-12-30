// Requests the browser makes itself for a page. A part of Alibi's page core, see core.js.
function coverRequests(K) {
  const { G, api, ErrorC, NAVP, hookMethod, hookCtor, tidied } = K;
  const DE = G.DOMException;
  const PromiseC = G.Promise;
  const promiseReject = PromiseC.reject;
  // Payment checks, passkeys and the browser's own sign-in window contact servers without any blocking
  // rule being asked. So while sites are blocked they are refused here, with errors the browser has too.
  const refuse = (target, key, name, text) => {
    if (!target) return;
    hookMethod(target, key, (self, args, orig) => (api.held
      ? rApply(promiseReject, PromiseC, [scrub(new DE(text, name), ErrorC)]) : tidied(rApply(orig, self, args))));
  };
  const DENIED = 'The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.';
  const CC = G.CredentialsContainer && G.CredentialsContainer.prototype;
  for (const k of each(['get', 'create', 'store'])) refuse(CC, k, 'NotAllowedError', DENIED);
  for (const k of each(['signalUnknownCredential', 'signalAllAcceptedCredentials', 'signalCurrentUserDetails'])) refuse(G.PublicKeyCredential, k, 'NotAllowedError', DENIED);
  refuse(G.IdentityCredential, 'disconnect', 'NetworkError', 'Error disconnecting account.');
  refuse(G.IdentityProvider, 'getUserInfo', 'NetworkError', 'Error retrieving user info.');
  refuse(NAVP, 'install', 'AbortError', 'The user aborted a request.');
  // <install> asks once it is clicked. (Not seen: one in a closed shadow root.)
  const IE = G.HTMLInstallElement;
  if (IE) {
    const isInstall = rGOPD(IE.prototype, 'manifest').get;
    const pathOf = G.Event.prototype.composedPath;
    const prevent = G.Event.prototype.preventDefault;
    rApply(G.EventTarget.prototype.addEventListener, G, ['click', (e) => {
      if (!api.held) return;
      const path = rApply(pathOf, e, []);
      for (let i = 0; i < path.length; i++) {
        try {
          rApply(isInstall, path[i], []);
        } catch (_) {
          continue; // something else
        }
        rApply(prevent, e, []);
      }
    }, true]);
  }
  // Speech recognition sends what you say to the browser's maker. Without the VPN it fails as if offline.
  const SR = G.webkitSpeechRecognition;
  if (SR) {
    const { start, abort } = SR.prototype;
    const send = G.EventTarget.prototype.dispatchEvent;
    const listen = G.EventTarget.prototype.addEventListener;
    const EventC = G.Event;
    const ErrorEventC = G.webkitSpeechRecognitionError || G.SpeechRecognitionErrorEvent;
    hookMethod(SR.prototype, 'start', (self, args) => {
      if (api.held) {
        rApply(rGOPD(SR.prototype, 'lang').get, self, []); // the browser's own error for anything else
        later(() => {
          rApply(send, self, [new ErrorEventC('error', { __proto__: null, error: 'network' })]);
          rApply(send, self, [new EventC('end')]);
        }, 0);
        return undefined;
      }
      const r = rApply(start, self, args);
      let on = true;
      rApply(listen, self, ['end', () => { on = false; }]);
      arrPush(api.sockets, {
        __proto__: null,
        open: () => on,
        close: () => {
          on = false;
          rApply(abort, self, []);
          return 'speech';
        },
        hold: () => {},
      });
      return r;
    });
  }
  const PR = G.PaymentRequest;
  if (PR) {
    refuse(PR.prototype, 'show', 'NotSupportedError', 'The payment method is not supported.');
    // Making one is enough to contact the payment service. Made with a method that has no address, it
    // works as in a browser that can't pay this way. Its own iterator: a page can replace an array's.
    const nothing = {
      __proto__: null,
      [Symbol.iterator]: () => {
        let done = false;
        return {
          __proto__: null,
          next: () => {
            const step = { __proto__: null, done, value: done ? undefined : { __proto__: null, supportedMethods: 'basic-card' } };
            done = true;
            return step;
          },
        };
      },
    };
    hookCtor(G, 'PaymentRequest', {
      construct: (t, args, nt) => rConstruct(t, api.held && args.length > 1 ? [nothing, args[1], args[2]] : args, nt),
    });
  }
}
