/* "Make a phone call" on the homepage card: name + mobile, an SMS code to
   confirm the number, then Tara calls. Server side: api/call-me/[step].js.
   home-scenes.js opens and closes this through window.TrufflCallMe. */
(function(){
  var f = document.getElementById('callme');
  if (!f) return;
  var line = document.getElementById('line');
  var steps = { details: f.querySelector('[data-step="details"]'), code: f.querySelector('[data-step="code"]') };
  var msg = f.querySelector('.cm-msg');
  var resendBtn = f.querySelector('[data-action="resend"]');
  var openedAt = 0, challenge = null, step = 'details', busy = false, timer = null;
  var INTRO = 'Get a call from Tara, our AI agent. Enter your name and mobile number.';

  function show(s){
    step = s;
    Object.keys(steps).forEach(function(k){ steps[k].hidden = k !== s; });
  }
  function say(text, kind){ msg.textContent = text || ''; msg.setAttribute('data-kind', kind || ''); }
  function setBusy(on){
    busy = on;
    Array.prototype.forEach.call(f.querySelectorAll('.cm-primary'), function(b){ b.disabled = on; });
    f.setAttribute('aria-busy', on ? 'true' : 'false');
  }
  function countdown(seconds){
    clearInterval(timer);
    var left = Math.max(0, seconds | 0);
    resendBtn.disabled = left > 0;
    resendBtn.textContent = left > 0 ? 'Resend code in ' + left + 's' : 'Resend code';
    timer = setInterval(function(){
      left -= 1;
      if (left <= 0){ clearInterval(timer); resendBtn.disabled = false; resendBtn.textContent = 'Resend code'; }
      else resendBtn.textContent = 'Resend code in ' + left + 's';
    }, 1000);
  }
  function post(name, body){
    return fetch('/api/call-me/' + name, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(d){ return { ok: r.ok, data: d }; });
    }).catch(function(){ return { ok: false, data: { message: 'Could not reach Truffl. Please check your connection and try again.' } }; });
  }
  function fail(d){ say(d.message || 'Something went wrong. Please try again.', 'error'); }

  function calling(d){
    challenge = null; clearInterval(timer);
    f.hidden = true; show('details');
    var from = d.callerId ? ' from ' + d.callerId : '';
    line.textContent = 'Tara is calling you now' + from + '. Please pick up.';
    say('');
  }

  function codeSent(d){
    challenge = d.challengeId;
    f.querySelector('[data-masked]').textContent = d.maskedPhone || 'your number';
    f.elements.code.value = '';
    show('code');
    say('');
    countdown(d.resendAfterSeconds || 30);
    f.elements.code.focus();
  }

  function sendCode(){
    var name = f.elements.name.value.trim();
    var phone = f.elements.phone.value.replace(/\D/g, '');
    if (phone.length === 12 && phone.indexOf('91') === 0) phone = phone.slice(2);
    if (phone.length === 11 && phone.charAt(0) === '0') phone = phone.slice(1);
    if (name.length < 2){ say('Please enter your name.', 'error'); f.elements.name.focus(); return; }
    if (!/^[6-9]\d{9}$/.test(phone)){ say('Please enter a 10-digit Indian mobile number.', 'error'); f.elements.phone.focus(); return; }
    if (!f.elements.consent.checked){ say('Please tick the box to agree to the call.', 'error'); f.elements.consent.focus(); return; }
    setBusy(true); say('Starting the call…');
    post('start', { name: name, phone: phone, consent: true, website: f.elements.website.value, elapsedMs: Date.now() - openedAt })
      .then(function(r){
        setBusy(false);
        if (!r.ok) return fail(r.data);
        // With SMS verification on, the server texts a code first; without it Tara is already calling.
        if (r.data.status === 'calling') calling(r.data); else codeSent(r.data);
      });
  }

  function confirm(){
    var code = f.elements.code.value.replace(/\D/g, '');
    if (code.length < 4 || code.length > 10){ say('Please enter the code from the SMS.', 'error'); f.elements.code.focus(); return; }
    setBusy(true); say('Checking…');
    post('verify', { challengeId: challenge, code: code }).then(function(r){
      setBusy(false);
      if (r.ok) return calling(r.data);
      fail(r.data);
      if (r.data.code === 'expired' || r.data.code === 'locked'){ challenge = null; resendBtn.disabled = true; show('details'); }
    });
  }

  f.addEventListener('submit', function(e){
    e.preventDefault();
    if (busy) return;
    if (step === 'details') sendCode(); else confirm();
  });
  resendBtn.addEventListener('click', function(){
    if (busy || !challenge) return;
    setBusy(true); say('Sending a new code…');
    post('start', { challengeId: challenge }).then(function(r){ setBusy(false); if (r.ok) codeSent(r.data); else fail(r.data); });
  });
  f.querySelector('[data-action="edit"]').addEventListener('click', function(){
    challenge = null; clearInterval(timer); show('details'); say(''); f.elements.phone.focus();
  });

  window.TrufflCallMe = {
    open: function(){
      if (f.hidden){
        f.hidden = false;
        openedAt = Date.now();
        if (!challenge) show('details');
        steps[step].hidden = false;
      }
      line.textContent = INTRO;
      var first = step === 'code' ? f.elements.code : f.elements.name;
      try { first.focus({ preventScroll: true }); } catch (_) { first.focus(); }
    },
    close: function(){ f.hidden = true; }
  };
})();
