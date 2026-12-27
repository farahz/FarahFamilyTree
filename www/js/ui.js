// Header auth controls, language switch, login modal, demo notice and toasts shared by all pages.
(function () {
  const FD = window.FamilyData;
  const { t, lang } = window.I18N;
  const cfg = window.FARAH_CONFIG;
  let currentUser = null;
  const listeners = [];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function toast(msg) {
    let el = document.querySelector('.toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function openModal(id) { document.getElementById(id).classList.add('open'); }
  function closeModal(id) { document.getElementById(id).classList.remove('open'); }

  const EYE = '<svg class="btn-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 9a3 3 0 100 6 3 3 0 000-6z"/><path class="slash" d="M4 3l16 18"/></svg>';

  function injectLoginModal() {
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.id = 'login-modal';
    wrap.innerHTML = '<form class="modal" id="login-form"></form>';
    document.body.appendChild(wrap);
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap || e.target.hasAttribute('data-close')) closeModal('login-modal');
    });
  }

  // One step of signing in. Fields are [id, label, input attributes]; `run` does the work; `link` is a second choice.
  function loginStep(title, intro, fields, button, run, link) {
    const form = document.getElementById('login-form');
    form.innerHTML = `
      <h2>${t(title)}</h2>
      <p class="muted">${t(intro)}</p>
      ${fields.map(([id, label, attrs]) => {
        const input = `<input id="${id}" required dir="ltr" ${attrs}>`;
        return `<div class="form-row"><label for="${id}">${t(label)}</label>${
          attrs.includes('type="password"') ? `<div class="pass" dir="ltr">${input}<button type="button" data-eye>${EYE}</button></div>` : input}</div>`;
      }).join('')}
      ${link ? `<button type="button" class="link" id="login-link">${t(link[0])}</button>` : ''}
      <div class="form-error" id="login-error" role="alert"></div>
      <div class="form-actions">
        <button type="button" class="btn btn-ghost" data-close>${t('cancel')}</button>
        <button type="submit" class="btn">${t(button)}</button>
      </div>`;
    const eyes = [...form.querySelectorAll('[data-eye]')];
    const reveal = (btn, on) => {
      btn.previousElementSibling.type = on ? 'text' : 'password';
      btn.classList.toggle('on', on);
      btn.title = t(on ? 'hide_password' : 'show_password');
      btn.setAttribute('aria-label', btn.title);
    };
    eyes.forEach((btn) => {
      reveal(btn, false);
      btn.onclick = () => reveal(btn, !btn.classList.contains('on'));
    });
    if (link) document.getElementById('login-link').onclick = link[1];
    form.onsubmit = async (e) => {
      e.preventDefault();
      eyes.forEach((btn) => reveal(btn, false)); // so the browser still offers to save it as a password
      const err = document.getElementById('login-error');
      const btn = form.querySelector('button[type=submit]');
      err.textContent = '';
      btn.disabled = true;
      try {
        await run((id) => document.getElementById(id).value);
      } catch (ex) {
        err.textContent = ex.message;
      } finally {
        btn.disabled = false;
      }
    };
    const inputs = [...form.querySelectorAll('input')];
    (inputs.find((i) => !i.value) || inputs[0]).focus();
  }

  const emailField = (value) => ['login-email', 'email', `type="email" autocomplete="username" value="${esc(value)}"`];
  const newPassword = ['login-new', 'new_password', 'type="password" autocomplete="new-password" minlength="10"'];
  function signedIn() {
    closeModal('login-modal');
    toast(t('logged_in'));
  }

  function loginForm(address = '') {
    loginStep('login_title', 'login_intro', [emailField(address), ['login-password', 'password', 'type="password" autocomplete="current-password"']], 'submit_login', async (val) => {
      const setPassword = await FD.auth.signIn(val('login-email').trim(), val('login-password'));
      if (!setPassword) return signedIn();
      loginStep('new_password_title', 'new_password_intro', [newPassword], 'save', async (v) => {
        await setPassword(v('login-new'));
        signedIn();
      });
    }, ['forgot', () => forgotForm(document.getElementById('login-email').value)]);
  }

  function forgotForm(address) {
    loginStep('forgot_title', 'forgot_intro', [emailField(address)], 'send_code', async (val) => {
      const email = val('login-email').trim();
      await FD.auth.forgot(email);
      loginStep('forgot_title', 'code_sent', [['login-code', 'code', 'inputmode="numeric" autocomplete="one-time-code"'], newPassword], 'save', async (v) => {
        await FD.auth.resetPassword(email, v('login-code'), v('login-new'));
        signedIn();
      });
    });
  }

  function renderAuth() {
    const area = document.getElementById('auth-area');
    if (!area) return;
    const langBtn = `<button class="btn btn-ghost btn-sm lang-toggle" id="lang-btn">${t('lang_switch')}</button>`;
    const treeSel = `<select class="tree-select" id="tree-select" title="${t('tree_switch')}" aria-label="${t('tree_switch')}">${
      cfg.datasets.map((d) => `<option value="${d.key}"${d.key === FD.dataset.key ? ' selected' : ''}>${esc(d.label[lang])}</option>`).join('')
    }</select>`;
    if (currentUser) {
      area.innerHTML = `${treeSel}${langBtn}<span class="auth-user" title="${esc(currentUser.email)}">${esc(currentUser.email)}</span>
        <button class="btn btn-ghost btn-sm" id="logout-btn">${t('logout')}</button>`;
      document.getElementById('logout-btn').onclick = async () => {
        await FD.auth.signOut();
        toast(t('logged_out'));
      };
    } else {
      area.innerHTML = `${treeSel}${langBtn}<button class="btn btn-sm" id="login-btn">${t('login')}</button>`;
      document.getElementById('login-btn').onclick = () => {
        if (!FD.live) return toast(t('demo_no_edit'));
        openModal('login-modal');
        loginForm();
      };
    }
    document.getElementById('lang-btn').onclick = window.I18N.switchLang;
    document.getElementById('tree-select').onchange = (e) => {
      // Person ids differ between datasets, so drop any selected person / search from the URL.
      const url = new URL(location.href);
      ['id', 'q'].forEach((k) => url.searchParams.delete(k));
      url.searchParams.set('tree', e.target.value);
      location.href = url.toString();
    };
  }

  function setUser(u) {
    currentUser = u;
    renderAuth();
    listeners.forEach((cb) => cb(u));
  }

  async function init() {
    if (!FD.live) {
      const note = document.createElement('div');
      note.className = 'demo-banner';
      note.textContent = t('demo_banner');
      document.body.prepend(note);
    }
    injectLoginModal();
    renderAuth();
    FD.auth.onChange(setUser);
    setUser(await FD.auth.user());
  }

  window.UI = {
    esc, toast, openModal, closeModal, init,
    user: () => currentUser,
    onUser(cb) { listeners.push(cb); },
  };
})();
