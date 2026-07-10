// ModHeader v2 — popup UI. All state lives in chrome.storage.local; the
// background worker compiles it to declarativeNetRequest rules.

'use strict';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SECTION_DEFS = [
  { id: 'request',  title: 'Request headers',         namePh: 'Header name',              valuePh: 'Header value',      autocomplete: true },
  { id: 'response', title: 'Response headers',        namePh: 'Header name',              valuePh: 'Header value',      autocomplete: true },
  { id: 'cookie',   title: 'Cookies',                 namePh: 'Cookie name',              valuePh: 'Cookie value' },
  { id: 'redirect', title: 'URL redirects',           namePh: 'Match URL pattern (* ok)', valuePh: 'Redirect to URL' },
  { id: 'csp',      title: 'Content-Security-Policy', namePh: 'Directive (script-src…)',  valuePh: 'Directive value' },
];
const SECTION_BY_ID = Object.fromEntries(SECTION_DEFS.map((s) => [s.id, s]));

const COMMON_HEADERS = [
  'Accept', 'Accept-Encoding', 'Accept-Language', 'Access-Control-Allow-Credentials',
  'Access-Control-Allow-Headers', 'Access-Control-Allow-Methods', 'Access-Control-Allow-Origin',
  'Authorization', 'Cache-Control', 'Connection', 'Content-Encoding', 'Content-Length',
  'Content-Security-Policy', 'Content-Type', 'Cookie', 'DNT', 'ETag', 'Expires', 'Forwarded',
  'From', 'Host', 'If-Match', 'If-Modified-Since', 'If-None-Match', 'Location', 'Origin',
  'Pragma', 'Proxy-Authorization', 'Range', 'Referer', 'Referrer-Policy', 'Retry-After',
  'Sec-Fetch-Dest', 'Sec-Fetch-Mode', 'Sec-Fetch-Site', 'Server', 'Set-Cookie',
  'Strict-Transport-Security', 'TE', 'Transfer-Encoding', 'Upgrade-Insecure-Requests',
  'User-Agent', 'Vary', 'Via', 'WWW-Authenticate', 'X-Api-Key', 'X-Csrf-Token',
  'X-Forwarded-For', 'X-Forwarded-Host', 'X-Forwarded-Proto', 'X-Frame-Options',
  'X-Requested-With',
];

const RESOURCE_TYPES = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'other',
];
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'CONNECT', 'TRACE'];

const FILTER_TYPES = [
  { id: 'url',      label: 'URL pattern' },
  { id: 'regex',    label: 'URL regex' },
  { id: 'tab',      label: 'Tab' },
  { id: 'resource', label: 'Resource type' },
  { id: 'method',   label: 'Method' },
];

const PROFILE_COLORS = ['#4f46e5', '#0e7490', '#b45309', '#15803d', '#be185d', '#7c3aed', '#b91c1c'];
const UNDO_LIMIT = 40;

const ICONS = {
  close: '<svg viewBox="0 0 20 20"><path d="M5.5 5.5l9 9m0-9l-9 9" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  more: '<svg viewBox="0 0 20 20"><circle cx="10" cy="4.5" r="1.5" fill="currentColor"/><circle cx="10" cy="10" r="1.5" fill="currentColor"/><circle cx="10" cy="15.5" r="1.5" fill="currentColor"/></svg>',
  plus: '<svg viewBox="0 0 20 20"><path d="M10 4.5v11M4.5 10h11" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 12 12"><path d="M2.5 4.5L6 8l3.5-3.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>',
};

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let state = null;
let undoStacks = {};
let searchQuery = '';
const collapsedSections = new Set();

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.random()}`);

function newRule() {
  return { id: uid(), enabled: true, name: '', value: '' };
}

function emptySections() {
  const out = {};
  for (const s of SECTION_DEFS) out[s.id] = { enabled: true, rules: [] };
  return out;
}

function newProfile(existing) {
  const badges = existing.map((p) => p.badge);
  let badge = 1;
  while (badges.includes(badge)) badge++;
  const sections = emptySections();
  sections.request.rules.push(newRule());
  return {
    id: uid(),
    name: `Profile ${badge}`,
    badge,
    color: PROFILE_COLORS[(badge - 1) % PROFILE_COLORS.length],
    enabled: true,
    paused: false,
    sections,
    filters: [],
  };
}

function activeProfile() {
  return state.profiles.find((p) => p.id === state.activeProfileId) || state.profiles[0];
}

async function loadState() {
  const { state: s } = await chrome.storage.local.get('state');
  if (s && Array.isArray(s.profiles) && s.profiles.length) {
    console.log('[ModHeader popup] loadState: loaded', s.profiles.length,
      'profile(s) from storage; activeProfileId =', s.activeProfileId);
    state = s;
    if (!state.profiles.some((p) => p.id === state.activeProfileId)) {
      state.activeProfileId = state.profiles[0].id;
    }
  } else {
    console.log('[ModHeader popup] loadState: no saved state — creating a default profile');
    const p = newProfile([]);
    state = { profiles: [p], activeProfileId: p.id, railExpanded: false };
    await saveState();
  }
  const sess = await chrome.storage.session.get('undoStacks').catch(() => ({}));
  undoStacks = (sess && sess.undoStacks) || {};
}

function saveState() {
  const p = activeProfile();
  const ruleCount = p
    ? Object.values(p.sections).reduce((n, s) => n + s.rules.length, 0)
    : 0;
  console.log('[ModHeader popup] saveState → storage.local:',
    `${state.profiles.length} profile(s), active "${p && p.name}" with ${ruleCount} rule(s)`);
  return chrome.storage.local.set({ state }).then(
    () => console.log('[ModHeader popup] saveState: storage write committed'),
    (e) => console.error('[ModHeader popup] saveState: storage write FAILED', e)
  );
}

function pushUndo() {
  const p = activeProfile();
  const stack = undoStacks[p.id] || (undoStacks[p.id] = []);
  stack.push(JSON.parse(JSON.stringify(p)));
  if (stack.length > UNDO_LIMIT) stack.shift();
  chrome.storage.session.set({ undoStacks }).catch(() => {});
  updateUndoButton();
}

function undo() {
  const p = activeProfile();
  const stack = undoStacks[p.id];
  if (!stack || !stack.length) return;
  const snapshot = stack.pop();
  const i = state.profiles.findIndex((x) => x.id === p.id);
  state.profiles[i] = snapshot;
  chrome.storage.session.set({ undoStacks }).catch(() => {});
  saveState();
  renderAll();
  toast('Change undone');
}

// A change to the active profile: snapshot for undo, apply, persist, redraw.
function mutateProfile(fn) {
  pushUndo();
  fn(activeProfile());
  saveState();
  renderAll();
}

// UI-level or cross-profile change: persist and redraw without an undo entry.
function mutateUi(fn) {
  fn();
  saveState();
  renderAll();
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (v === true) node.setAttribute(k, '');
    else if (v !== false && v != null) node.setAttribute(k, v);
  }
  node.append(...children.filter((c) => c != null));
  return node;
}

function onAccentColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#ffffff';
  const n = parseInt(m[1], 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => {
    c /= 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.45 ? '#1b1e28' : '#ffffff';
}

let toastTimer = null;
function toast(msg) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const t = el('div', { class: 'toast' }, msg);
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 2200);
}

// Undo snapshot exactly once per focus session on a text field.
function undoOnFirstEdit(input) {
  input.addEventListener('focus', () => (input.dataset.undoPushed = ''));
  input.addEventListener('input', () => {
    if (input.dataset.undoPushed === '') {
      input.dataset.undoPushed = '1';
      pushUndo();
    }
  });
}

// ---------------------------------------------------------------------------
// Menus and dialogs
// ---------------------------------------------------------------------------

function closeMenus() {
  document.querySelectorAll('.menu').forEach((m) => m.remove());
}

// items: {label, icon?, danger?, badgeColor?, badgeText?, note?, switchOn?, onClick}
// or 'sep' or {title}
function openMenu(anchor, items) {
  closeMenus();
  const menu = el('div', { class: 'menu', role: 'menu' });
  for (const item of items) {
    if (item === 'sep') { menu.append(el('div', { class: 'menu-sep' })); continue; }
    if (item.title) { menu.append(el('div', { class: 'menu-title' }, item.title)); continue; }
    const btn = el('button', {
      class: 'menu-item' + (item.danger ? ' danger' : ''),
      role: 'menuitem',
      onclick: (e) => {
        e.stopPropagation();
        closeMenus();
        item.onClick && item.onClick();
      },
    });
    if (item.badgeText != null) {
      btn.append(el('span', { class: 'mi-badge', style: `background:${item.badgeColor}` }, String(item.badgeText)));
    } else if (item.icon) {
      btn.append(el('span', { class: 'mi-icon', html: item.icon }));
    }
    btn.append(el('span', {}, item.label));
    if (item.note) btn.append(el('span', { class: 'mi-note' }, item.note));
    if (item.switchOn !== undefined) {
      const sw = el('span', { class: 'mi-switch' + (item.switchOn ? ' on' : '') });
      if (item.onSwitch) {
        sw.addEventListener('click', (e) => {
          e.stopPropagation();
          closeMenus();
          item.onSwitch();
        });
      }
      btn.append(sw);
    }
    menu.append(btn);
  }
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  let left = Math.min(r.left, window.innerWidth - mw - 8);
  let top = r.bottom + 4;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 4);
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${top}px`;
  menu.querySelector('.menu-item')?.focus();
}

document.addEventListener('click', (e) => {
  if (!e.target.closest('.menu')) closeMenus();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeMenus(); closeOverlay(); }
});

function closeOverlay() {
  const ov = $('overlay');
  ov.hidden = true;
  ov.replaceChildren();
}

function showDialog(build) {
  const ov = $('overlay');
  ov.replaceChildren();
  const dlg = el('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true' });
  build(dlg);
  ov.append(dlg);
  ov.hidden = false;
  ov.onclick = (e) => { if (e.target === ov) closeOverlay(); };
}

function confirmDialog({ title, message, confirmLabel, onConfirm }) {
  showDialog((dlg) => {
    dlg.append(
      el('h2', {}, title),
      el('p', {}, message),
      el('div', { class: 'dlg-actions' },
        el('button', { class: 'btn btn-ghost', onclick: closeOverlay }, 'Cancel'),
        el('button', {
          class: 'btn btn-danger',
          onclick: () => { closeOverlay(); onConfirm(); },
        }, confirmLabel)
      )
    );
    dlg.querySelector('.btn-ghost').focus();
  });
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderAll() {
  const p = activeProfile();
  document.documentElement.style.setProperty('--accent', p.color);
  document.documentElement.style.setProperty('--on-accent', onAccentColor(p.color));
  renderRail();
  renderBar();
  renderSections();
  renderScope();
  applySearch();
}

function renderRail() {
  $('rail').classList.toggle('collapsed', !state.railExpanded);
  const host = $('railProfiles');
  host.replaceChildren();
  // Only the selected profile is applied to traffic; clicking switches in one click.
  for (const prof of state.profiles) {
    const isActive = prof.id === state.activeProfileId;
    const applied = isActive && !prof.paused;
    host.append(el('button', {
      class: 'rail-btn rail-profile' + (isActive ? ' active' : ''),
      role: 'listitem',
      title: `${prof.name}${applied ? ' — active' : isActive && prof.paused ? ' — active, paused' : ''}`,
      onclick: () => {
        if (!isActive) mutateUi(() => { state.activeProfileId = prof.id; });
      },
    },
      el('span', { class: 'rail-badge-wrap' },
        el('span', {
          class: 'rail-badge',
          style: `background:${prof.color};color:${onAccentColor(prof.color)}`,
        }, String(prof.badge)),
        el('span', { class: 'rail-status' + (applied ? ' on' : '') })
      ),
      el('span', { class: 'rail-label' }, prof.name)
    ));
  }
}

function updateUndoButton() {
  const stack = undoStacks[activeProfile().id];
  $('undoBtn').disabled = !stack || stack.length === 0;
}

function renderBar() {
  const p = activeProfile();
  $('profileBadge').textContent = p.badge;
  if (document.activeElement !== $('profileName')) $('profileName').value = p.name;
  $('profileBar').classList.toggle('paused', p.paused);
  $('pausedChip').hidden = !p.paused;
  $('pauseIcon').toggleAttribute('hidden', p.paused);
  $('playIcon').toggleAttribute('hidden', !p.paused);
  $('pauseBtn').title = p.paused ? 'Resume profile' : 'Pause profile';
  updateUndoButton();
}

function renderSections() {
  const p = activeProfile();
  const host = $('sections');
  host.replaceChildren();
  for (const def of SECTION_DEFS) {
    const section = p.sections[def.id];
    if (!section || section.rules.length === 0) continue; // R-7.5
    host.append(buildSection(def, section, p));
  }
  if (p.filters.length > 0) host.append(buildFiltersSection(p));
}

function buildSectionHead({ checked, title, count, onToggle, onAdd, onMore, collapseKey }) {
  const chevTitle = el('span', { class: 'section-title', html: ICONS.chev });
  chevTitle.append(
    el('span', {}, title),
    el('span', { class: 'section-count' }, `· ${count}`)
  );
  chevTitle.addEventListener('click', () => {
    if (collapsedSections.has(collapseKey)) collapsedSections.delete(collapseKey);
    else collapsedSections.add(collapseKey);
    chevTitle.closest('.section').classList.toggle('collapsed');
  });
  return el('div', { class: 'section-head' },
    el('input', {
      type: 'checkbox', title: 'Enable all rules in this section',
      onchange: onToggle, ...(checked ? { checked: true } : {}),
    }),
    chevTitle,
    el('button', { class: 'icon-btn', title: 'Add rule', html: ICONS.plus, onclick: onAdd }),
    el('button', { class: 'icon-btn', title: 'Section options', html: ICONS.more, onclick: onMore })
  );
}

function buildSection(def, section, profile) {
  const rows = el('div', { class: 'rows' });
  for (const rule of section.rules) rows.append(buildRuleRow(def, section, rule));

  const wrap = el('div', {
    class: 'section' + (collapsedSections.has(def.id) ? ' collapsed' : ''),
    dataset: { section: def.id },
  },
    buildSectionHead({
      checked: section.enabled,
      title: def.title,
      count: section.rules.length,
      collapseKey: def.id,
      onToggle: (e) => mutateProfile((p) => { p.sections[def.id].enabled = e.target.checked; }),
      onAdd: () => addRule(def.id),
      onMore: (e) => {
        e.stopPropagation();
        openMenu(e.currentTarget, [
          { label: 'Enable all rules', onClick: () => mutateProfile((p) => p.sections[def.id].rules.forEach((r) => (r.enabled = true))) },
          { label: 'Disable all rules', onClick: () => mutateProfile((p) => p.sections[def.id].rules.forEach((r) => (r.enabled = false))) },
          { label: 'Paste rules from clipboard', onClick: () => pasteRules(def.id) },
          'sep',
          {
            label: 'Clear all rules', danger: true,
            onClick: () => confirmDialog({
              title: `Clear ${def.title}?`,
              message: `All ${section.rules.length} rule(s) in this section will be removed. You can bring them back with Undo.`,
              confirmLabel: 'Clear all',
              onConfirm: () => mutateProfile((p) => { p.sections[def.id].rules = []; }),
            }),
          },
        ]);
      },
    }),
    el('div', { class: 'section-body' }, rows)
  );
  return wrap;
}

function buildRuleRow(def, section, rule) {
  // undoOnFirstEdit must register its input listener before the mutating one
  // so the undo snapshot is taken before the first keystroke lands in state.
  const nameInput = el('input', {
    class: 'field name', value: rule.name, placeholder: def.namePh,
    spellcheck: 'false', autocomplete: 'off',
    ...(def.autocomplete ? { list: 'headerNames' } : {}),
  });
  undoOnFirstEdit(nameInput);
  nameInput.addEventListener('input', (e) => { rule.name = e.target.value; saveState(); });
  const valueInput = el('input', {
    class: 'field value', value: rule.value, placeholder: def.valuePh,
    spellcheck: 'false', autocomplete: 'off',
  });
  undoOnFirstEdit(valueInput);
  valueInput.addEventListener('input', (e) => { rule.value = e.target.value; saveState(); });

  const row = el('div', { class: 'row' + (rule.enabled ? '' : ' rule-off') },
    el('input', {
      type: 'checkbox', title: 'Enable rule',
      onchange: () => mutateProfile(() => { rule.enabled = !rule.enabled; }),
      ...(rule.enabled ? { checked: true } : {}),
    }),
    nameInput,
    valueInput,
    el('button', {
      class: 'icon-btn remove', title: 'Remove rule (undoable)', html: ICONS.close,
      onclick: () => mutateProfile((p) => {
        const rules = p.sections[def.id].rules;
        rules.splice(rules.findIndex((r) => r.id === rule.id), 1);
      }),
    }),
    el('button', {
      class: 'icon-btn', title: 'Rule options', html: ICONS.more,
      onclick: (e) => { e.stopPropagation(); openRuleMenu(e.currentTarget, def, rule); },
    })
  );

  const wrap = el('div', { class: 'rule', dataset: { id: rule.id, section: def.id }, draggable: 'false' }, row);

  if (rule.comment !== undefined) {
    const comment = el('input', {
      class: 'row-comment', value: rule.comment, placeholder: 'Comment…',
    });
    undoOnFirstEdit(comment);
    comment.addEventListener('input', (e) => { rule.comment = e.target.value; saveState(); });
    wrap.append(comment);
  }

  attachDrag(wrap, def.id);
  return wrap;
}

function openRuleMenu(anchor, def, rule) {
  const items = [
    {
      label: rule.comment !== undefined ? 'Remove comment' : 'Add comment',
      onClick: () => mutateProfile(() => {
        if (rule.comment !== undefined) delete rule.comment;
        else rule.comment = '';
      }),
    },
    {
      label: 'Duplicate rule',
      onClick: () => mutateProfile((p) => {
        const rules = p.sections[def.id].rules;
        const i = rules.findIndex((r) => r.id === rule.id);
        rules.splice(i + 1, 0, { ...JSON.parse(JSON.stringify(rule)), id: uid() });
      }),
    },
    'sep',
    { title: 'Convert to' },
  ];
  for (const other of SECTION_DEFS) {
    if (other.id === def.id) continue;
    items.push({
      label: other.title,
      onClick: () => mutateProfile((p) => {
        const rules = p.sections[def.id].rules;
        rules.splice(rules.findIndex((r) => r.id === rule.id), 1);
        p.sections[other.id].rules.push(rule);
      }),
    });
  }
  openMenu(anchor, items);
}

// --------------------------------------------------------------- filters --

function buildFiltersSection(profile) {
  const rows = el('div', { class: 'rows' });
  for (const f of profile.filters) rows.append(buildFilterRow(profile, f));

  return el('div', { class: 'section' + (collapsedSections.has('filters') ? ' collapsed' : '') },
    buildSectionHead({
      checked: profile.filters.every((f) => f.enabled),
      title: 'Filters',
      count: profile.filters.length,
      collapseKey: 'filters',
      onToggle: (e) => mutateProfile((p) => p.filters.forEach((f) => (f.enabled = e.target.checked))),
      onAdd: () => addFilter(),
      onMore: (e) => {
        e.stopPropagation();
        openMenu(e.currentTarget, [
        {
          label: 'Clear all filters', danger: true,
          onClick: () => confirmDialog({
            title: 'Clear all filters?',
            message: 'Modifications will apply to all requests again. You can bring the filters back with Undo.',
            confirmLabel: 'Clear filters',
            onConfirm: () => mutateProfile((p) => { p.filters = []; }),
          }),
        },
        ]);
      },
    }),
    el('div', { class: 'section-body' }, rows)
  );
}

function buildFilterRow(profile, f) {
  const modeSel = el('select', {
    class: 'field',
    onchange: (e) => mutateProfile(() => { f.mode = e.target.value; }),
  },
    el('option', { value: 'include', ...(f.mode === 'include' ? { selected: true } : {}) }, 'Include'),
    el('option', { value: 'exclude', ...(f.mode === 'exclude' ? { selected: true } : {}) }, 'Exclude')
  );
  const typeSel = el('select', {
    class: 'field',
    onchange: (e) => {
      const type = e.target.value;
      pushUndo();
      f.type = type;
      f.value = '';
      if (type === 'resource') f.value = 'main_frame';
      if (type === 'method') f.value = 'GET';
      saveState();
      renderAll();
      if (type === 'tab') {
        chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
          if (tab) { f.value = String(tab.id); saveState(); renderAll(); }
        }).catch(() => {});
      }
    },
  }, ...FILTER_TYPES.map((t) =>
    el('option', { value: t.id, ...(f.type === t.id ? { selected: true } : {}) }, t.label)
  ));

  let valueCtl;
  if (f.type === 'resource' || f.type === 'method') {
    const opts = f.type === 'resource' ? RESOURCE_TYPES : METHODS;
    valueCtl = el('select', {
      class: 'field value',
      onchange: (e) => mutateProfile(() => { f.value = e.target.value; }),
    }, ...opts.map((o) => el('option', { value: o, ...(f.value === o ? { selected: true } : {}) }, o)));
  } else {
    const ph = f.type === 'url' ? 'URL pattern, e.g. *://*.example.com/*'
      : f.type === 'regex' ? 'Regular expression'
      : 'Tab ID';
    valueCtl = el('input', {
      class: 'field value', value: f.value, placeholder: ph,
      spellcheck: 'false', autocomplete: 'off',
      oninput: (e) => { f.value = e.target.value; saveState(); renderScope(); },
    });
    undoOnFirstEdit(valueCtl);
  }

  return el('div', { class: 'rule' },
    el('div', { class: 'row filter-row' + (f.enabled ? '' : ' rule-off') },
      el('input', {
        type: 'checkbox', title: 'Enable filter',
        onchange: () => mutateProfile(() => { f.enabled = !f.enabled; }),
        ...(f.enabled ? { checked: true } : {}),
      }),
      modeSel,
      typeSel,
      valueCtl,
      el('button', {
        class: 'icon-btn remove', title: 'Remove filter (undoable)', html: ICONS.close,
        onclick: () => mutateProfile((p) => {
          p.filters.splice(p.filters.findIndex((x) => x.id === f.id), 1);
        }),
      })
    )
  );
}

// ---------------------------------------------------------------- scope ---

function hasActiveFilters(p) {
  return p.filters.some((f) => f.enabled && String(f.value).length > 0);
}

function renderScope() {
  const p = activeProfile();
  $('scopeMsg').textContent = hasActiveFilters(p)
    ? 'Modifications apply only to requests that match the filters above.'
    : 'These modifications apply to all requests. Add a filter to narrow which requests are modified.';
}

// ------------------------------------------------------------- add rules --

function addRule(sectionId, focus = true) {
  collapsedSections.delete(sectionId);
  mutateProfile((p) => p.sections[sectionId].rules.push(newRule()));
  const rows = document.querySelectorAll(`.rule[data-section="${sectionId}"]`);
  const last = rows[rows.length - 1];
  if (last) {
    last.querySelector('.row').classList.add('adding');
    if (focus) last.querySelector('.field.name').focus();
  }
}

function addFilter() {
  collapsedSections.delete('filters');
  mutateProfile((p) => p.filters.push({ id: uid(), enabled: true, mode: 'include', type: 'url', value: '' }));
  const inputs = document.querySelectorAll('.filter-row input.field.value');
  inputs[inputs.length - 1]?.focus();
}

async function pasteRules(sectionId) {
  try {
    const text = await navigator.clipboard.readText();
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    const rules = [];
    for (const line of lines) {
      const m = /^([^:]+):\s?(.*)$/.exec(line);
      if (m) rules.push({ id: uid(), enabled: true, name: m[1].trim(), value: m[2] });
    }
    if (!rules.length) { toast('Clipboard has no "Name: value" lines'); return; }
    mutateProfile((p) => p.sections[sectionId].rules.push(...rules));
    toast(`Added ${rules.length} rule(s)`);
  } catch {
    toast('Could not read the clipboard');
  }
}

// ---------------------------------------------------------------- search --

function applySearch() {
  const q = searchQuery.trim().toLowerCase();
  const p = activeProfile();
  for (const wrap of document.querySelectorAll('#sections .rule[data-id]')) {
    const section = p.sections[wrap.dataset.section];
    const rule = section?.rules.find((r) => r.id === wrap.dataset.id);
    const hit = !q || !rule ||
      rule.name.toLowerCase().includes(q) || rule.value.toLowerCase().includes(q);
    wrap.classList.toggle('search-miss', !hit);
  }
  for (const sec of document.querySelectorAll('#sections .section[data-section]')) {
    const anyVisible = sec.querySelector('.rule:not(.search-miss)');
    sec.style.display = anyVisible ? '' : 'none';
  }
}

// ------------------------------------------------------------ drag'n'drop --

let dragCtx = null;

function attachDrag(wrap, sectionId) {
  wrap.addEventListener('mousedown', (e) => {
    wrap.draggable = !e.target.closest('input, select, button');
  });
  wrap.addEventListener('dragstart', (e) => {
    dragCtx = { id: wrap.dataset.id, section: sectionId };
    wrap.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  });
  wrap.addEventListener('dragend', () => {
    dragCtx = null;
    wrap.classList.remove('dragging');
    wrap.draggable = false;
    clearDropMarks();
  });
  wrap.addEventListener('dragover', (e) => {
    if (!dragCtx || dragCtx.section !== sectionId || dragCtx.id === wrap.dataset.id) return;
    e.preventDefault();
    clearDropMarks();
    const r = wrap.getBoundingClientRect();
    wrap.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
  });
  wrap.addEventListener('drop', (e) => {
    if (!dragCtx || dragCtx.section !== sectionId || dragCtx.id === wrap.dataset.id) return;
    e.preventDefault();
    const before = wrap.classList.contains('drop-before');
    const { id } = dragCtx;
    mutateProfile((p) => {
      const rules = p.sections[sectionId].rules;
      const from = rules.findIndex((r) => r.id === id);
      const [moved] = rules.splice(from, 1);
      let to = rules.findIndex((r) => r.id === wrap.dataset.id);
      if (!before) to += 1;
      rules.splice(to, 0, moved);
    });
  });
}

function clearDropMarks() {
  document.querySelectorAll('.drop-before, .drop-after')
    .forEach((n) => n.classList.remove('drop-before', 'drop-after'));
}

// ---------------------------------------------------------------------------
// Import / export
// ---------------------------------------------------------------------------

function exportPayload(profile) {
  const copy = JSON.parse(JSON.stringify(profile));
  return JSON.stringify({ modheader: 2, exportedAt: new Date().toISOString(), profiles: [copy] }, null, 2);
}

function downloadProfile(profile) {
  const blob = new Blob([exportPayload(profile)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: `${profile.name.replace(/[^\w.-]+/g, '_')}.modheader.json` });
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  toast('Profile exported');
}

async function copyProfile(profile) {
  try {
    await navigator.clipboard.writeText(exportPayload(profile));
    toast('Profile copied to clipboard');
  } catch {
    toast('Could not write to the clipboard');
  }
}

function sanitizeImportedProfile(raw, existing) {
  if (typeof raw !== 'object' || raw === null) throw new Error('Profile entry is not an object.');
  if (typeof raw.name !== 'string' || !raw.name.trim()) throw new Error('Profile is missing a name.');
  const base = newProfile(existing);
  base.name = raw.name.trim().slice(0, 80);
  if (/^#[0-9a-f]{6}$/i.test(raw.color || '')) base.color = raw.color;
  base.enabled = raw.enabled !== false;
  base.paused = raw.paused === true;
  base.sections = emptySections();
  const sections = raw.sections || {};
  for (const def of SECTION_DEFS) {
    const src = sections[def.id];
    if (!src) continue;
    if (typeof src !== 'object' || !Array.isArray(src.rules)) {
      throw new Error(`Section "${def.id}" is malformed.`);
    }
    base.sections[def.id].enabled = src.enabled !== false;
    for (const r of src.rules) {
      if (typeof r !== 'object' || typeof r.name !== 'string' || typeof r.value !== 'string') {
        throw new Error(`A rule in "${def.id}" is malformed (name and value must be strings).`);
      }
      const rule = { id: uid(), enabled: r.enabled !== false, name: r.name, value: r.value };
      if (typeof r.comment === 'string') rule.comment = r.comment;
      base.sections[def.id].rules.push(rule);
    }
  }
  base.filters = [];
  if (raw.filters != null) {
    if (!Array.isArray(raw.filters)) throw new Error('"filters" must be an array.');
    for (const f of raw.filters) {
      if (typeof f !== 'object' || !FILTER_TYPES.some((t) => t.id === f.type) ||
          !['include', 'exclude'].includes(f.mode) || typeof f.value !== 'string') {
        throw new Error('A filter entry is malformed.');
      }
      base.filters.push({ id: uid(), enabled: f.enabled !== false, mode: f.mode, type: f.type, value: f.value });
    }
  }
  return base;
}

// R-12.3: parse and validate fully before touching existing state.
function importText(text, reportError) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    reportError('Not valid JSON.');
    return false;
  }
  const rawProfiles = Array.isArray(parsed?.profiles) ? parsed.profiles
    : (parsed && parsed.sections ? [parsed] : null);
  if (!rawProfiles || !rawProfiles.length) {
    reportError('Expected {"modheader": 2, "profiles": [...]} or a single profile object.');
    return false;
  }
  const imported = [];
  try {
    for (const raw of rawProfiles) {
      imported.push(sanitizeImportedProfile(raw, [...state.profiles, ...imported]));
    }
  } catch (e) {
    reportError(e.message);
    return false;
  }
  mutateUi(() => {
    state.profiles.push(...imported);
    state.activeProfileId = imported[imported.length - 1].id;
  });
  toast(`Imported ${imported.length} profile(s)`);
  return true;
}

function importFromFile() {
  const picker = $('filePicker');
  picker.value = '';
  picker.onchange = () => {
    const file = picker.files[0];
    if (!file) return;
    file.text().then((text) => {
      importText(text, (msg) => showImportDialog(text, `Import failed: ${msg}`));
    });
  };
  picker.click();
}

function showImportDialog(prefill = '', error = '') {
  showDialog((dlg) => {
    const ta = el('textarea', { placeholder: '{"modheader": 2, "profiles": [ … ]}', spellcheck: 'false' });
    ta.value = prefill;
    const err = el('div', { class: 'dlg-error' }, error);
    dlg.append(
      el('h2', {}, 'Import profile'),
      el('p', {}, 'Paste an exported ModHeader profile. Import is validated first and never changes your existing profiles on failure.'),
      ta, err,
      el('div', { class: 'dlg-actions' },
        el('button', { class: 'btn btn-ghost', onclick: closeOverlay }, 'Cancel'),
        el('button', {
          class: 'btn btn-filled',
          onclick: () => {
            if (importText(ta.value, (msg) => (err.textContent = msg))) closeOverlay();
          },
        }, 'Import')
      )
    );
    ta.focus();
  });
}

// ---------------------------------------------------------------------------
// Profile operations
// ---------------------------------------------------------------------------

function createProfile() {
  mutateUi(() => {
    const p = newProfile(state.profiles);
    state.profiles.push(p);
    state.activeProfileId = p.id;
  });
  $('profileName').focus();
  $('profileName').select();
}

function cloneProfile() {
  mutateUi(() => {
    const src = activeProfile();
    const copy = JSON.parse(JSON.stringify(src));
    const fresh = newProfile(state.profiles);
    copy.id = fresh.id;
    copy.badge = fresh.badge;
    copy.name = `${src.name} copy`;
    for (const def of SECTION_DEFS) copy.sections[def.id].rules.forEach((r) => (r.id = uid()));
    copy.filters.forEach((f) => (f.id = uid()));
    state.profiles.push(copy);
    state.activeProfileId = copy.id;
  });
}

function deleteProfile() {
  const p = activeProfile();
  confirmDialog({
    title: `Delete "${p.name}"?`,
    message: 'The profile and all of its rules and filters will be permanently removed. This cannot be undone.',
    confirmLabel: 'Delete profile',
    onConfirm: () => mutateUi(() => {
      state.profiles = state.profiles.filter((x) => x.id !== p.id);
      delete undoStacks[p.id];
      chrome.storage.session.set({ undoStacks }).catch(() => {});
      if (!state.profiles.length) state.profiles.push(newProfile([]));
      state.activeProfileId = state.profiles[0].id;
    }),
  });
}

function pickColor() {
  const picker = $('colorPicker');
  picker.value = activeProfile().color;
  picker.onchange = () => mutateProfile((p) => { p.color = picker.value; });
  picker.click();
}

// ---------------------------------------------------------------------------
// Static wiring
// ---------------------------------------------------------------------------

function wire() {
  $('railToggle').onclick = () => mutateUi(() => { state.railExpanded = !state.railExpanded; });

  $('searchBtn').onclick = () => {
    if (!state.railExpanded) mutateUi(() => { state.railExpanded = true; });
    setTimeout(() => $('searchInput').focus(), 120);
  };
  $('searchInput').oninput = (e) => {
    searchQuery = e.target.value; // R-5.4
    applySearch();
  };

  $('railImport').onclick = (e) => {
    e.stopPropagation();
    openMenu(e.currentTarget, [
      { label: 'Import from file…', onClick: importFromFile },
      { label: 'Paste JSON…', onClick: () => showImportDialog() },
    ]);
  };

  $('railSort').onclick = (e) => {
    e.stopPropagation();
    const sortAll = (dir) => mutateProfile((p) => {
      for (const def of SECTION_DEFS) {
        p.sections[def.id].rules.sort((a, b) => dir * a.name.localeCompare(b.name));
      }
    });
    openMenu(e.currentTarget, [
      { title: 'Sort rules in this profile' },
      { label: 'By name, A → Z', onClick: () => sortAll(1) },
      { label: 'By name, Z → A', onClick: () => sortAll(-1) },
    ]);
  };

  $('railFeedback').onclick = () => {
    chrome.tabs.create({ url: 'mailto:project000jwd@gmail.com?subject=ModHeader%20feedback' });
  };
  $('railHelp').onclick = showHelp;

  const nameInput = $('profileName');
  undoOnFirstEdit(nameInput);
  nameInput.addEventListener('input', () => {
    activeProfile().name = nameInput.value;
    saveState();
    renderRail();
  });

  $('undoBtn').onclick = undo;
  $('addProfileBtn').onclick = createProfile;
  $('pauseBtn').onclick = () => mutateProfile((p) => { p.paused = !p.paused; });
  $('exportBtn').onclick = (e) => {
    e.stopPropagation();
    openMenu(e.currentTarget, [
      { label: 'Download as file', onClick: () => downloadProfile(activeProfile()) },
      { label: 'Copy to clipboard', onClick: () => copyProfile(activeProfile()) },
    ]);
  };
  $('expandBtn').onclick = () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('popup.html?expanded=1') });
    window.close();
  };
  $('profileMenuBtn').onclick = (e) => {
    e.stopPropagation();
    openMenu(e.currentTarget, [
      { label: 'Rename', onClick: () => { $('profileName').focus(); $('profileName').select(); } },
      { label: 'Clone profile', onClick: cloneProfile },
      { label: 'Change color…', onClick: pickColor },
      'sep',
      { label: 'Export to file', onClick: () => downloadProfile(activeProfile()) },
      { label: 'Copy to clipboard', onClick: () => copyProfile(activeProfile()) },
      'sep',
      { label: 'Delete profile…', danger: true, onClick: deleteProfile },
    ]);
  };

  // R-10.1: + MOD presents a chooser of modification types.
  $('addModBtn').onclick = (e) => {
    e.stopPropagation();
    openMenu(e.currentTarget, [
      { title: 'Add modification' },
      ...SECTION_DEFS.map((def) => ({ label: def.title, onClick: () => addRule(def.id) })),
    ]);
  };
  $('addFilterBtn').onclick = () => addFilter();
}

function showHelp() {
  showDialog((dlg) => {
    dlg.append(
      el('h2', {}, 'How ModHeader works'),
      el('ul', {},
        el('li', {}, 'Rules apply to matching requests as soon as you type — there is no save button.'),
        el('li', {}, 'A rule with an empty name is kept but never applied.'),
        el('li', {}, 'Request header rules replace an existing header of the same name.'),
        el('li', {}, 'Without filters, rules apply to every request. Add filters with the FILTER button; include filters of the same kind are OR-ed, different kinds are AND-ed, and exclude filters always win.'),
        el('li', {}, 'Only one profile is applied at a time: the one selected in the left rail. Pause suspends it without deleting anything.'),
        el('li', {}, 'Everything is stored locally on this device. Nothing is uploaded, and the extension works fully offline.'),
      ),
      el('div', { class: 'dlg-actions' },
        el('button', { class: 'btn btn-filled', onclick: closeOverlay }, 'Got it')
      )
    );
  });
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

async function init() {
  if (new URLSearchParams(location.search).has('expanded')) {
    document.documentElement.classList.add('expanded');
  }
  const datalist = $('headerNames');
  for (const h of COMMON_HEADERS) datalist.append(el('option', { value: h }));

  await loadState();
  wire();
  renderAll();
}

init();
