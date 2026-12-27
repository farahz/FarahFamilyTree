// Shared data access (the site's API on AWS, or the bundled demo JSON), auth and family-tree helpers.
(function () {
  const ds = window.FARAH_DATASET;
  const aws = window.FARAH_AWS;
  const live = !!aws;
  const { t, displayName, nameEn, nameAr } = window.I18N;
  const fail = (code) => Object.assign(new Error(t('e_' + code)), { code }); // every code has a text e_<code> in i18n.js

  // ---------- Sign-in with AWS Cognito ----------
  const STORE = 'farah-login'; // { email, refresh }: the refresh token keeps this device signed in
  let login = null;
  try { login = live && JSON.parse(localStorage.getItem(STORE)); } catch (e) { /* storage unavailable */ }
  let access = null; // { token, until }, kept in memory only
  let refreshing = null;
  let changed = () => {};

  function remember(value) {
    login = value;
    if (!value) access = null;
    try {
      if (value) localStorage.setItem(STORE, JSON.stringify(value));
      else localStorage.removeItem(STORE);
    } catch (e) { /* storage unavailable: signed in until the page closes */ }
  }

  async function cognito(action, body) {
    let res;
    try {
      res = await fetch(`https://cognito-idp.${aws.region}.amazonaws.com/`, {
        method: 'POST',
        body: JSON.stringify({ ClientId: aws.clientId, ...body }),
        headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': `AWSCognitoIdentityProviderService.${action}` },
      });
    } catch (e) { throw fail('offline'); }
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    throw fail({
      NotAuthorizedException: 'bad_login', UserNotFoundException: 'bad_login', InvalidPasswordException: 'weak_password',
      CodeMismatchException: 'bad_code', ExpiredCodeException: 'bad_code', TooManyRequestsException: 'too_many',
      LimitExceededException: 'too_many', PasswordResetRequiredException: 'reset_needed',
    }[String(data.__type || '').split('#').pop()] || 'internal');
  }

  function accept(email, result) {
    access = { token: result.AccessToken, until: Date.now() + (result.ExpiresIn - 60) * 1000 };
    remember({ email, refresh: result.RefreshToken || login.refresh });
  }

  // The access token lasts an hour; a new one is fetched when needed, once even for several requests.
  async function token() {
    if (!login) throw fail('signed_out');
    if (access && access.until > Date.now()) return access.token;
    if (!refreshing) {
      refreshing = cognito('InitiateAuth', { AuthFlow: 'REFRESH_TOKEN_AUTH', AuthParameters: { REFRESH_TOKEN: login.refresh } })
        .then((r) => accept(login.email, r.AuthenticationResult))
        .catch((e) => {
          if (e.code !== 'bad_login') throw e;
          remember(null);
          changed(null);
          throw fail('signed_out');
        })
        .finally(() => { refreshing = null; });
    }
    await refreshing;
    return access.token;
  }

  const user = () => (login ? { email: login.email } : null);
  const auth = {
    async user() { return user(); },
    // Resolves to null when signed in, or to a function that takes the new password on the first sign-in.
    async signIn(email, password) {
      const r = await cognito('InitiateAuth', { AuthFlow: 'USER_PASSWORD_AUTH', AuthParameters: { USERNAME: email, PASSWORD: password } });
      const done = (result) => { accept(email, result); changed(user()); return null; };
      if (r.AuthenticationResult) return done(r.AuthenticationResult);
      if (r.ChallengeName !== 'NEW_PASSWORD_REQUIRED') throw fail('internal');
      return async (newPassword) => done((await cognito('RespondToAuthChallenge', {
        ChallengeName: r.ChallengeName, Session: r.Session,
        ChallengeResponses: { USERNAME: r.ChallengeParameters.USER_ID_FOR_SRP || email, NEW_PASSWORD: newPassword },
      })).AuthenticationResult);
    },
    forgot: (email) => cognito('ForgotPassword', { Username: email }),
    async resetPassword(email, code, password) {
      await cognito('ConfirmForgotPassword', { Username: email, ConfirmationCode: code.trim(), Password: password });
      await auth.signIn(email, password);
    },
    async signOut() {
      const refresh = login && login.refresh;
      remember(null);
      changed(null);
      if (refresh) await cognito('RevokeToken', { Token: refresh }).catch(console.warn);
    },
    onChange(cb) { changed = cb; },
  };

  // ---------- People ----------
  async function call(method, path, body) {
    if (!live) throw new Error(t('read_only'));
    const headers = {};
    if (method !== 'GET') headers.Authorization = `Bearer ${await token()}`;
    if (body) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(`/api/trees/${ds.key}/people${path}`, { method, headers, body: body && JSON.stringify(body) });
    } catch (e) { throw fail('offline'); }
    const data = await res.json().catch(() => null);
    if (res.ok && data) return data;
    if (res.status === 401) access = null;
    const code = data && data.error;
    throw fail(['not_found', 'has_children', 'busy'].includes(code) ? code
      : res.status === 401 ? 'signed_out' : res.status === 429 ? 'too_many' : 'internal');
  }

  async function loadPersons() {
    if (live) return call('GET', '');
    const res = await fetch(ds.json);
    if (!res.ok) throw new Error(t('load_failed'));
    return res.json();
  }
  const addPerson = (person) => call('POST', '', person);
  const updatePerson = (id, patch) => call('PATCH', `/${id}`, patch);
  const deletePerson = (id) => call('DELETE', `/${id}`);

  // Arabic-aware search normalization: strip diacritics/tatweel and unify letter variants.
  function normalize(s) {
    return (s || '')
      .toLowerCase()
      .replace(/[ً-ٰٟـ]/g, '')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Index persons by id, children and generation.
  function buildIndex(persons) {
    const byId = new Map();
    const children = new Map();
    persons.forEach((p) => {
      byId.set(p.id, p);
      children.set(p.id, []);
    });
    const roots = [];
    persons.forEach((p) => {
      if (p.father_id != null && byId.has(p.father_id)) children.get(p.father_id).push(p);
      else roots.push(p);
    });
    children.forEach((list) => list.sort((a, b) => a.id - b.id));

    function ancestors(id) {
      const chain = [];
      let p = byId.get(id);
      while (p && chain.length < 100) {
        chain.push(p);
        p = p.father_id != null ? byId.get(p.father_id) : null;
      }
      return chain; // self first, root last
    }

    function descendantCount(id) {
      let n = 0;
      const stack = [...children.get(id)];
      while (stack.length) {
        const c = stack.pop();
        n++;
        stack.push(...children.get(c.id));
      }
      return n;
    }

    function lineageName(id, max = 4) {
      const chain = ancestors(id).slice(0, max);
      return chain
        .map((p, i) => (i === 0 ? displayName(p) : t(chain[i - 1].sex === 'F' ? 'daughter_of' : 'son_of') + ' ' + displayName(p)))
        .join(' ');
    }

    const keyCache = new Map(); // id -> normalized [name, English name, Arabic name]

    // "زهير اديب" / "zuhier adib" finds Zuhier whose father is Adib: token i must match ancestor i,
    // in either the Arabic or the English form of the name.
    function search(query, limit = 30) {
      const tokens = normalize(query).split(' ').filter(Boolean);
      if (!tokens.length) return [];
      const results = [];
      const keys = (q) => {
        let k = keyCache.get(q.id);
        if (!k) keyCache.set(q.id, (k = [q.name, nameEn(q), nameAr(q)].map(normalize)));
        return k;
      };
      for (const p of persons) {
        const chain = ancestors(p.id);
        if (chain.length < tokens.length) continue;
        if (tokens.every((tok, i) => keys(chain[i]).some((k) => k.includes(tok)))) {
          const exact = keys(p).some((k) => k === tokens[0]) ? 0 : 1;
          results.push({ person: p, score: exact * 1000 + chain.length });
        }
      }
      results.sort((a, b) => a.score - b.score);
      return results.slice(0, limit).map((r) => r.person);
    }

    const generations = Math.max(0, ...persons.map((p) => ancestors(p.id).length));

    // The alternate-name column is editable only when the data has it (the demo copy may not).
    const hasAltName = persons.length > 0 && ds.altField in persons[0];

    return { persons, byId, children, roots, ancestors, descendantCount, lineageName, search, generations, hasAltName };
  }

  window.FamilyData = { live, dataset: ds, altField: ds.altField, loadPersons, addPerson, updatePerson, deletePerson, auth, normalize, buildIndex };
})();
