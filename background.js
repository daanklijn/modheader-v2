// ModHeader v2 — background service worker.
// Reads profile state from chrome.storage.local and compiles it into
// declarativeNetRequest rules. Everything is on-device; no network I/O.

const STATE_KEY = 'state';

// Headers that declarativeNetRequest allows the `append` operation on
// (request side). Cookie is the one we rely on for the Cookies section.

// ---------------------------------------------------------------------------
// Filter compilation
//
// Semantics (R-9.5, documented in README):
//   - include filters of the same type are OR'ed together
//   - filters of different types are AND'ed
//   - exclude filters always AND (a match on any exclude prevents the mod)
// URL/regex excludes are compiled to `allow` rules at the profile's own
// priority; DNR suppresses modifyHeaders rules whose priority is <= a
// matching allow rule.
// ---------------------------------------------------------------------------

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function wildcardToRegex(pattern) {
  return pattern.split('*').map(escapeRegex).join('.*');
}

function filterPatternToRegex(f) {
  return f.type === 'regex' ? f.value : wildcardToRegex(f.value);
}

function compileCondition(filters) {
  const cond = {};
  const active = filters.filter((f) => f.enabled && String(f.value).length > 0);

  const urlIncludes = active.filter(
    (f) => (f.type === 'url' || f.type === 'regex') && f.mode === 'include'
  );
  if (urlIncludes.length === 1) {
    cond.regexFilter = filterPatternToRegex(urlIncludes[0]);
  } else if (urlIncludes.length > 1) {
    cond.regexFilter =
      '(?:' + urlIncludes.map((f) => `(?:${filterPatternToRegex(f)})`).join('|') + ')';
  }

  const tabs = (mode) =>
    active
      .filter((f) => f.type === 'tab' && f.mode === mode)
      .map((f) => parseInt(f.value, 10))
      .filter((n) => Number.isInteger(n));
  const tabIn = tabs('include');
  const tabEx = tabs('exclude');
  if (tabIn.length) cond.tabIds = tabIn;
  if (tabEx.length) cond.excludedTabIds = tabEx;

  const res = (mode) =>
    active.filter((f) => f.type === 'resource' && f.mode === mode).map((f) => f.value);
  const resIn = [...new Set(res('include'))];
  const resEx = [...new Set(res('exclude'))];
  if (resIn.length) cond.resourceTypes = resIn;
  else if (resEx.length) cond.excludedResourceTypes = resEx;

  const meth = (mode) =>
    active
      .filter((f) => f.type === 'method' && f.mode === mode)
      .map((f) => f.value.toLowerCase());
  const methIn = [...new Set(meth('include'))];
  const methEx = [...new Set(meth('exclude'))];
  if (methIn.length) cond.requestMethods = methIn;
  else if (methEx.length) cond.excludedRequestMethods = methEx;

  const urlExcludes = active.filter(
    (f) => (f.type === 'url' || f.type === 'regex') && f.mode === 'exclude'
  );

  const needsSession = tabIn.length > 0 || tabEx.length > 0;
  return { cond, urlExcludes, needsSession };
}

// ---------------------------------------------------------------------------
// Profile compilation
// ---------------------------------------------------------------------------

function enabledRules(profile, sectionId) {
  const section = profile.sections[sectionId];
  if (!section || !section.enabled) return [];
  return section.rules.filter((r) => r.enabled && r.name.trim().length > 0);
}

function compileProfile(profile, priority) {
  const { cond, urlExcludes, needsSession } = compileCondition(profile.filters || []);
  const rules = [];

  const requestHeaders = [];
  const responseHeaders = [];

  for (const r of enabledRules(profile, 'request')) {
    requestHeaders.push({ header: r.name.trim(), operation: 'set', value: r.value });
  }
  for (const r of enabledRules(profile, 'cookie')) {
    requestHeaders.push({
      header: 'cookie',
      operation: 'append',
      value: `${r.name.trim()}=${r.value}`,
    });
  }
  for (const r of enabledRules(profile, 'response')) {
    responseHeaders.push({ header: r.name.trim(), operation: 'set', value: r.value });
  }
  const cspRules = enabledRules(profile, 'csp');
  if (cspRules.length) {
    const policy = cspRules
      .map((r) => `${r.name.trim()} ${r.value}`.trim())
      .join('; ');
    responseHeaders.push({
      header: 'content-security-policy',
      operation: 'set',
      value: policy,
    });
  }

  if (requestHeaders.length || responseHeaders.length) {
    const action = { type: 'modifyHeaders' };
    if (requestHeaders.length) action.requestHeaders = requestHeaders;
    if (responseHeaders.length) action.responseHeaders = responseHeaders;
    rules.push({ priority, action, condition: { ...cond } });
  }

  // URL redirects: the row's name is the match pattern, value the destination.
  for (const r of enabledRules(profile, 'redirect')) {
    if (!r.value) continue;
    const condition = { ...cond, regexFilter: wildcardToRegex(r.name.trim()) };
    const redirect = /\\\d/.test(r.value)
      ? { regexSubstitution: r.value }
      : { url: r.value };
    rules.push({ priority, action: { type: 'redirect', redirect }, condition });
  }

  // URL exclude filters become allow rules that suppress this profile's
  // modifications (and, by DNR semantics, any lower-priority profile's).
  if (rules.length) {
    for (const f of urlExcludes) {
      rules.push({
        priority,
        action: { type: 'allow' },
        condition: { regexFilter: filterPatternToRegex(f) },
      });
    }
  }

  const activeRuleCount =
    ['request', 'response', 'cookie', 'redirect', 'csp'].reduce(
      (n, s) => n + enabledRules(profile, s).length,
      0
    );

  return { rules, needsSession, activeRuleCount };
}

// ---------------------------------------------------------------------------
// Rebuild
// ---------------------------------------------------------------------------

async function isRegexOk(regexFilter) {
  try {
    const r = await chrome.declarativeNetRequest.isRegexSupported({ regex: regexFilter });
    return r.isSupported;
  } catch {
    return false;
  }
}

async function rebuild() {
  const { [STATE_KEY]: state } = await chrome.storage.local.get(STATE_KEY);
  const dynamicRules = [];
  const sessionRules = [];
  let activeCount = 0;
  let accent = '#4f46e5';

  if (state && Array.isArray(state.profiles)) {
    // Only the profile selected in the popup is applied to traffic, and only
    // while it is not paused — resolution is trivially deterministic (R-11.2).
    const profiles = state.profiles.filter(
      (p) => p.id === state.activeProfileId && !p.paused
    );

    for (const p of profiles) {
      const { rules, needsSession, activeRuleCount } = compileProfile(p, p.badge);
      activeCount += activeRuleCount;
      for (const rule of rules) {
        if (rule.condition.regexFilter && !(await isRegexOk(rule.condition.regexFilter))) {
          console.warn('ModHeader: unsupported regex skipped:', rule.condition.regexFilter);
          continue;
        }
        (needsSession ? sessionRules : dynamicRules).push(rule);
      }
    }
    const activeProfile = state.profiles.find((p) => p.id === state.activeProfileId);
    if (activeProfile && activeProfile.color) accent = activeProfile.color;
  }

  dynamicRules.forEach((r, i) => (r.id = i + 1));
  sessionRules.forEach((r, i) => (r.id = i + 1));

  try {
    const oldDyn = await chrome.declarativeNetRequest.getDynamicRules();
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: oldDyn.map((r) => r.id),
      addRules: dynamicRules,
    });
    const oldSes = await chrome.declarativeNetRequest.getSessionRules();
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: oldSes.map((r) => r.id),
      addRules: sessionRules,
    });
  } catch (e) {
    console.error('ModHeader: failed to apply rules', e);
    await chrome.action.setBadgeText({ text: '!' });
    await chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
    return;
  }

  // R-11.5: the toolbar button shows how many modifications are active.
  await chrome.action.setBadgeText({ text: activeCount > 0 ? String(activeCount) : '' });
  await chrome.action.setBadgeBackgroundColor({ color: accent });
}

let rebuildTimer = null;
function scheduleRebuild() {
  if (rebuildTimer) clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(() => {
    rebuildTimer = null;
    rebuild();
  }, 150);
}

chrome.runtime.onInstalled.addListener(scheduleRebuild);
chrome.runtime.onStartup.addListener(scheduleRebuild);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[STATE_KEY]) scheduleRebuild();
});
