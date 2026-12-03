// Small UI helpers: escaping, modal dialogs, toast, signature pad.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const opts = (values, selected, placeholder = '— select —') =>
  `<option value="">${esc(placeholder)}</option>` + values.map((v) => `<option ${v === selected ? 'selected' : ''}>${esc(v)}</option>`).join('');

export function toast(msg, kind = 'info') {
  const t = document.createElement('div');
  t.className = `toast toast-${kind}`;
  t.setAttribute('role', 'status');
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), 4000);
}

export function modal(html, { onMount } = {}) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap';
    wrap.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
    document.body.append(wrap);
    const close = (v) => { wrap.remove(); resolve(v); };
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('[data-close]');
      if (b) close(b.dataset.close === 'ok' ? (wrap.__value?.() ?? true) : null);
    });
    onMount?.(wrap, close);
  });
}

/** Signature or approved digital acknowledgement. Resolves { name, contact, method, image?, signedAt } or null. */
export function signatureDialog({ title, name = '', contact = '', showContact = true, ackText }) {
  return modal(`
    <h3>${esc(title)}</h3>
    <label>Full name<input id="sg-name" value="${esc(name)}" autocomplete="off"></label>
    ${showContact ? `<label>Phone / e-mail<input id="sg-contact" value="${esc(contact)}" autocomplete="off"></label>` : ''}
    <div class="seg" role="radiogroup" aria-label="Signature method">
      <button type="button" class="on" data-m="drawn">Draw signature</button><button type="button" data-m="acknowledgement">Digital acknowledgement</button>
    </div>
    <div id="sg-draw"><canvas id="sg-canvas" width="600" height="200" aria-label="Signature pad"></canvas>
      <button type="button" class="link" id="sg-clear">Clear</button></div>
    <label id="sg-ack" hidden class="check"><input type="checkbox" id="sg-ack-box"> ${esc(ackText || 'I confirm I have reviewed this visit record and agree with its contents.')}</label>
    <p class="err" id="sg-err"></p>
    <div class="row-end"><button type="button" data-close="cancel" class="secondary">Cancel</button><button type="button" id="sg-ok">Sign</button></div>`, {
    onMount(w, close) {
      let method = 'drawn', drawn = false;
      const cv = $('#sg-canvas', w), ctx = cv.getContext('2d');
      ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.strokeStyle = '#111';
      let down = false;
      const pos = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
      cv.addEventListener('pointerdown', (e) => { down = true; cv.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.moveTo(...pos(e)); });
      cv.addEventListener('pointermove', (e) => { if (!down) return; ctx.lineTo(...pos(e)); ctx.stroke(); drawn = true; });
      cv.addEventListener('pointerup', () => { down = false; });
      $('#sg-clear', w).onclick = () => { ctx.clearRect(0, 0, cv.width, cv.height); drawn = false; };
      $$('.seg button', w).forEach((b) => b.onclick = () => {
        method = b.dataset.m; $$('.seg button', w).forEach((x) => x.classList.toggle('on', x === b));
        $('#sg-draw', w).hidden = method !== 'drawn'; $('#sg-ack', w).hidden = method === 'drawn';
      });
      $('#sg-ok', w).onclick = () => {
        const n = $('#sg-name', w).value.trim();
        const err = !n ? 'Enter the full name' : method === 'drawn' && !drawn ? 'Draw the signature' : method !== 'drawn' && !$('#sg-ack-box', w).checked ? 'Tick the acknowledgement' : '';
        if (err) { $('#sg-err', w).textContent = err; return; }
        close({ name: n, contact: showContact ? $('#sg-contact', w).value.trim() : undefined, method, image: method === 'drawn' ? cv.toDataURL('image/png') : null, signedAt: new Date().toISOString() });
      };
    },
  });
}

export function download(filename, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
