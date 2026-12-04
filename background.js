// ModHeader v2 — background service worker.
// Reads profile state from chrome.storage.local and compiles it into
// declarativeNetRequest rules. Everything is on-device; no network I/O.

const STATE_KEY = 'state';

// ---------------------------------------------------------------------------
// Debug logging. Everything is prefixed so it's easy to filter in the service
// worker console (chrome://extensions → ModHeader → "service worker"). Set
// DEBUG to false to silence. `log.dump` pretty-prints rule payloads.
// ---------------------------------------------------------------------------
const DEBUG = true;
const t0 = Date.now();
function stamp() {
  return `+${String(Date.now() - t0).padStart(5, ' ')}ms`;
}
const log = Object.assign(
  (...a) => DEBUG && console.log('[ModHeader]', stamp(), ...a),
  {
    warn: (...a) => DEBUG && console.warn('[ModHeader]', stamp(), ...a),
    error: (...a) => console.error('[ModHeader]', stamp(), ...a),
    dump: (label, obj) =>
      DEBUG && console.log('[ModHeader]', stamp(), label, JSON.stringify(obj, null, 2)),
  }
);

log('service worker script evaluated; manifest permissions:',
  (chrome.runtime.getManifest().permissions || []).join(', '),
  '| host:', (chrome.runtime.getManifest().host_permissions || []).join(', '));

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

// Every declarativeNetRequest resource type. Chrome's crucial default: when a
// rule's condition omits `resourceTypes`, it matches every type EXCEPT
// `main_frame` — so a rule with an empty condition never touches top-level page
// navigations. We therefore set this explicitly whenever the user hasn't
// restricted resource types, so header rules apply to the page load itself.
const ALL_RESOURCE_TYPES = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'other',
];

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
  // No resource-type filter: match everything, including main_frame, which DNR
  // would otherwise silently exclude (see ALL_RESOURCE_TYPES above).
  else cond.resourceTypes = ALL_RESOURCE_TYPES;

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
    
    // Determine if the user is attempting to use regex capture groups
    const isRegexSub = /\\\d/.test(r.value);
    
    // If they are using \1, \2, etc., pass the raw regex. Otherwise, fall back to wildcards.
    const condition = { 
      ...cond, 
      regexFilter: isRegexSub ? r.name.trim() : wildcardToRegex(r.name.trim()) 
    };
    
    const redirect = isRegexSub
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
        condition: { regexFilter: filterPatternToRegex(f), resourceTypes: ALL_RESOURCE_TYPES },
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
  log('rebuild: START — reading state from storage.local');
  const { [STATE_KEY]: state } = await chrome.storage.local.get(STATE_KEY);
  const dynamicRules = [];
  const sessionRules = [];
  let activeCount = 0;
  let accent = '#4f46e5';

  if (!state) {
    log.warn('rebuild: no state in storage yet — open the popup at least once. Clearing rules.');
  } else if (!Array.isArray(state.profiles)) {
    log.warn('rebuild: state.profiles is not an array:', typeof state.profiles);
  } else {
    log(`rebuild: ${state.profiles.length} profile(s) in storage; activeProfileId =`,
      state.activeProfileId);
    log('rebuild: profiles summary:',
      state.profiles.map((p) => ({
        id: p.id, name: p.name, badge: p.badge, paused: p.paused,
        active: p.id === state.activeProfileId,
      })));

    // Only the profile selected in the popup is applied to traffic, and only
    // while it is not paused — resolution is trivially deterministic (R-11.2).
    const profiles = state.profiles.filter(
      (p) => p.id === state.activeProfileId && !p.paused
    );
    if (profiles.length === 0) {
      const sel = state.profiles.find((p) => p.id === state.activeProfileId);
      if (!sel) log.warn('rebuild: activeProfileId matches NO profile — nothing to apply.');
      else if (sel.paused) log('rebuild: active profile is PAUSED — nothing to apply.');
    }

    for (const p of profiles) {
      const { rules, needsSession, activeRuleCount } = compileProfile(p, p.badge);
      activeCount += activeRuleCount;
      log(`rebuild: profile "${p.name}" (badge ${p.badge}) compiled to ${rules.length} DNR rule(s); ` +
        `${activeRuleCount} enabled non-empty source rule(s); needsSession=${needsSession}`);
      if (activeRuleCount === 0) {
        log.warn(`rebuild: profile "${p.name}" produced no rules. ` +
          'Check that at least one rule is enabled AND has a non-empty name, ' +
          'and that its section checkbox is on.');
      }
      for (const rule of rules) {
        if (rule.condition.regexFilter && !(await isRegexOk(rule.condition.regexFilter))) {
          log.warn('rebuild: unsupported regex skipped:', rule.condition.regexFilter);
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

  log(`rebuild: prepared ${dynamicRules.length} dynamic + ${sessionRules.length} session rule(s)`);
  log.dump('rebuild: dynamicRules payload =', dynamicRules);
  if (sessionRules.length) log.dump('rebuild: sessionRules payload =', sessionRules);

  try {
    const oldDyn = await chrome.declarativeNetRequest.getDynamicRules();
    log(`rebuild: replacing ${oldDyn.length} existing dynamic rule(s)`);
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: oldDyn.map((r) => r.id),
      addRules: dynamicRules,
    });
    const oldSes = await chrome.declarativeNetRequest.getSessionRules();
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: oldSes.map((r) => r.id),
      addRules: sessionRules,
    });
    const applied = await chrome.declarativeNetRequest.getDynamicRules();
    log(`rebuild: SUCCESS — getDynamicRules() now returns ${applied.length} rule(s)`);
    log.dump('rebuild: rules Chrome now holds =', applied);
  } catch (e) {
    log.error('rebuild: FAILED to apply rules —', e && e.message ? e.message : e);
    log.error('rebuild: the rejected payload was:', JSON.stringify(dynamicRules));
    if (e && e.stack) log.error('rebuild: stack:', e.stack);
    await chrome.action.setBadgeText({ text: '!' });
    await chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
    return;
  }

  // R-11.5: the toolbar button shows how many modifications are active.
  await chrome.action.setBadgeText({ text: activeCount > 0 ? String(activeCount) : '' });
  await chrome.action.setBadgeBackgroundColor({ color: accent });
  log(`rebuild: DONE — badge set to "${activeCount > 0 ? activeCount : ''}"`);
}

// Rebuilds can be requested faster than they finish (e.g. while typing in the
// popup). Never defer with setTimeout: an MV3 service worker can be terminated
// before a bare timer fires, silently dropping the rebuild and leaving no rules
// registered. Instead run immediately — the in-flight chrome.* calls keep the
// worker alive — and coalesce any requests that arrive mid-run into one more
// pass. Returning the promise from each listener also holds the worker open.
let rebuilding = null;
let rerunRequested = false;
function scheduleRebuild(reason) {
  if (rebuilding) {
    rerunRequested = true;
    log(`scheduleRebuild(${reason}): a rebuild is in flight — coalescing into a trailing pass`);
    return rebuilding;
  }
  log(`scheduleRebuild(${reason}): starting rebuild`);
  rebuilding = (async () => {
    try {
      do {
        rerunRequested = false;
        await rebuild();
      } while (rerunRequested);
    } catch (e) {
      log.error('scheduleRebuild: unexpected error', e && e.stack ? e.stack : e);
    } finally {
      rebuilding = null;
    }
  })();
  return rebuilding;
}

chrome.runtime.onInstalled.addListener((details) => {
  log('event: onInstalled —', details.reason);
  return scheduleRebuild('onInstalled');
});
chrome.runtime.onStartup.addListener(() => {
  log('event: onStartup');
  return scheduleRebuild('onStartup');
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[STATE_KEY]) {
    log('event: storage.local "state" changed');
    return scheduleRebuild('storageChange');
  }
});

// Also reconcile whenever the worker cold-starts for any reason (e.g. after an
// idle shutdown), not only on the events above — so the live rules can never
// silently drift from stored state.
log('service worker top-level: triggering initial reconcile');
scheduleRebuild('workerStart');
