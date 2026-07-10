# ModHeader v2

A Chrome extension for modifying HTTP request and response headers, cookies,
URL redirects and Content-Security-Policy — controlled from a toolbar popup.
All state is stored locally on your device; the extension makes no network
requests and works fully offline.

## Install (unpacked)

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this folder.
4. Pin the ModHeader button to the toolbar.

## Using it

- Click the toolbar button to open the popup. Changes apply to subsequent
  requests immediately — there is no save button.
- **+ MOD** adds a rule of a chosen type (request header, response header,
  cookie, URL redirect, CSP). Sections appear once they have rules.
- **FILTER** adds a filter row. Without filters, modifications apply to every
  request.
- The left rail holds search, the full profile list, import ("new from
  file"), sort, feedback and help. The hamburger expands it. Every profile is
  listed with its badge and status; click one to switch to it — the list
  scrolls when it grows long.
- The header bar holds undo, new profile, pause, export, expand (opens the
  same UI in a resizable tab) and the profile menu (rename, clone, color,
  export, delete).
- Rows can be reordered by dragging, toggled individually, duplicated,
  commented, or converted to another modification type via their `⋮` menu.
- The toolbar badge shows the number of rules currently being applied.

## Behavior notes

### Resolution order (deterministic)

Exactly one profile is applied to traffic at a time: the profile selected in
the popup, unless it is paused. Consequences:

- A request-header rule **replaces** an existing header of the same name; it
  never appends a duplicate. (Cookie rules append to the `Cookie` header.)
- Switching profiles in the left rail atomically swaps which rule set is
  applied; the toolbar badge reflects the newly active profile.
- A rule with an empty name is kept in the UI but never applied.

### Filter semantics

A request is modified only if it satisfies the whole filter set:

- **Include** filters of the *same* type are OR-ed (any may match).
- Filters of *different* types are AND-ed.
- **Exclude** filters always AND: a request matching any exclude is left alone.

Filter types: URL pattern (`*` wildcards), URL regex (RE2), tab, resource
type, and request method.

Tab-restricted profiles use session rules, which Chrome clears on restart;
they are rebuilt automatically the next time the browser starts (tab IDs do
not survive a restart, so re-pick the tab).

### Import / export

Export (file or clipboard) produces:

```json
{ "modheader": 2, "exportedAt": "…", "profiles": [ { "name": "…", "sections": { … }, "filters": [ … ] } ] }
```

Import accepts that format or a single profile object, validates it fully
before touching anything, and never alters existing profiles on failure.
Both operations are entirely on-device.

### Storage

Everything lives in `chrome.storage.local` (undo history in
`chrome.storage.session`). Nothing is transmitted anywhere.

## Development

- `popup.html` / `popup.css` / `popup.js` — the popup UI.
- `background.js` — compiles profiles into `declarativeNetRequest`
  dynamic/session rules and maintains the toolbar badge.
- No build step; load the folder directly.
