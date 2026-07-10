# ModHeader Chrome Extension — Requirements

## 1. Overview

ModHeader is a Chrome extension that lets users modify HTTP request and response headers for traffic originating from their browser. The extension is controlled through a popup surface anchored to the browser toolbar button.

## 2. Scope

**In scope:** popup UI, profile management, header modification rules, filters, enable/disable controls, import/export.

**Out of scope:** user accounts, cloud sync, any server-side component, mobile browsers.

All extension state is stored locally on the user's device. There is no account system and no network transmission of user data.

## 3. Surface and Presentation

- **R-3.1** The extension MUST be invoked via a browser action button in the Chrome toolbar.
- **R-3.2** Clicking the button MUST render the UI as a popup (dropdown) overlaying the browser chrome. It MUST NOT open a new tab or window.
- **R-3.3** The popup MUST close when the user clicks outside of it, and MUST persist all state changes made before closing.
- **R-3.4** The popup MUST offer an "expand" control that opens the same UI in a larger, resizable surface for users editing many rules.
- **R-3.5** The popup MUST render at a fixed width appropriate to Chrome popup constraints (approximately 750–800 px) with vertical scrolling when content overflows.

## 4. Visual Design

The attached screenshot of the current ModHeader popup is the normative reference for **layout and structure**. It is *not* the reference for visual style.

- **R-4.1** The UI MUST match the screenshot structurally. Every region, control, and its position relative to the others MUST be preserved:
  - Left navigation rail down the full left edge, hamburger at top, icons stacked below it.
  - Profile header bar across the top of the main area, containing (left to right) the numbered badge, the profile name, then the right-aligned action icons.
  - Main content area below the header bar, containing section titles with their rules beneath them.
  - Each section title row: checkbox, title, right-aligned add and overflow controls.
  - Each rule row: checkbox, name field, value field, right-aligned remove and overflow controls.
  - Informational message below the rules, above the primary actions.
  - `+ MOD` and `FILTER` buttons side by side, left-aligned, directly beneath that message.
- **R-4.2** No region MAY be added, removed, reordered, or relocated relative to the screenshot.
- **R-4.3** The visual style MUST be modernized. The screenshot's styling is the baseline to improve on, not to reproduce.
- **R-4.4** Modernization SHOULD include:
  - A refined type scale with a contemporary sans-serif; no italic section titles.
  - Softer, more generous spacing and consistent vertical rhythm between rows.
  - Rounded corners and restrained elevation in place of hard rules and flat blocks.
  - A cohesive color system rather than saturated primary blue and red used in isolation; destructive controls signaled by color *and* shape or position.
  - Clear hover, focus, active, and disabled states on every interactive control.
  - Input fields with visible boundaries in all states, not bare underlines.
  - Smooth transitions on state changes (row add/remove, section collapse, rail expand).
- **R-4.5** The redesign MUST NOT compromise information density. The rule list is the primary working surface and MUST remain scannable at a glance, with the same approximate number of rows visible without scrolling.
- **R-4.6** The interface MUST support both light and dark themes, following the browser or OS preference.
- **R-4.7** The profile accent color (R-6.7) MUST drive the header bar and badge in both themes, and MUST remain legible against the bar's text and icons at any user-chosen hue.

## 5. Left Navigation Rail

A persistent vertical rail runs down the left edge of the popup.

- **R-5.1** A hamburger control at the top MUST toggle the rail between icon-only and expanded (icon + label) states.
- **R-5.2** The rail MUST contain, in order: search, profile selector, import/export (or "new from file"), sort, feedback, and help.
- **R-5.3** The profile entry in the rail MUST display the active profile's badge number and a status indicator showing whether that profile is currently enabled.
- **R-5.4** Search MUST filter the visible rules by header name and header value as the user types.
- **R-5.5** Sort MUST reorder rules within the active profile; the chosen order MUST persist.

## 6. Profiles

- **R-6.1** The system MUST support multiple named profiles. Each profile is an independent set of modification rules and filters.
- **R-6.2** Exactly one profile MUST be active in the popup at a time. Multiple profiles MAY be enabled simultaneously and applied together to traffic.
- **R-6.3** Each profile MUST have a user-editable name, defaulting to `Profile N`.
- **R-6.4** Each profile MUST be assigned a badge number, displayed in a circular badge in the header bar.
- **R-6.5** The profile header bar MUST expose the following actions:
  - Undo — reverts the last change to the active profile.
  - Add (`+`) — creates a new profile.
  - Pause — temporarily suspends all modifications for the active profile without deleting them. The paused state MUST be visually distinct.
  - Export — writes a portable representation of the profile to a local file or the clipboard. It MUST NOT upload the profile anywhere.
  - Expand — see R-3.4.
  - Overflow (`⋮`) — profile-level menu (rename, clone, delete, color, export, and similar).
- **R-6.6** Deleting a profile MUST require confirmation and MUST NOT be silently destructive.
- **R-6.7** The profile MUST support a user-selected accent color, applied to the header bar and badge.

## 7. Modification Sections

Rules are grouped into collapsible sections by modification type (e.g. *Request headers*, *Response headers*, *Cookies*, *URL redirects*, *CSP*).

- **R-7.1** Each section MUST have a checkbox that enables or disables every rule in that section at once.
- **R-7.2** Each section MUST have an add (`+`) control that appends a new empty rule row to that section.
- **R-7.3** Each section MUST have an overflow (`⋮`) menu for section-level operations (e.g. clear all, disable all, paste).
- **R-7.4** Section titles MUST render distinctly from rule rows.
- **R-7.5** Sections with no rules SHOULD be hidden until the user adds a rule of that type via `+ MOD`.

## 8. Rule Rows

Each rule row within a section represents one header modification.

- **R-8.1** A row MUST consist of: an enable checkbox, a name field, a value field, a remove control (`×`), and an overflow menu (`⋮`).
- **R-8.2** The enable checkbox MUST toggle that individual rule independently of its siblings and of the section checkbox.
- **R-8.3** The name field MUST accept any valid HTTP header name and SHOULD offer autocomplete from a list of common headers.
- **R-8.4** The value field MUST accept arbitrary strings, including empty values.
- **R-8.5** A rule with an empty name MUST NOT be applied to traffic, and MUST NOT block the user from saving other rules.
- **R-8.6** The remove control MUST delete the row immediately; deletion MUST be recoverable via Undo (R-6.5).
- **R-8.7** The row overflow menu MUST offer per-rule operations (e.g. comment/description, duplicate, convert to a different modification type).
- **R-8.8** Rows MUST support reordering within their section.
- **R-8.9** Changes to a rule MUST take effect on subsequent requests without requiring an explicit save action.

## 9. Filters

- **R-9.1** In the absence of any filter, modifications MUST apply to all requests. The UI MUST state this explicitly.
- **R-9.2** The `FILTER` action MUST add a filter row to the active profile.
- **R-9.3** Filters MUST support, at minimum: URL pattern matching (including regex), tab restriction, resource-type restriction, and request-method restriction.
- **R-9.4** Filters MUST support both include and exclude semantics.
- **R-9.5** Multiple filters on one profile MUST combine such that a request is modified only if it satisfies the filter set.

## 10. Primary Actions

- **R-10.1** `+ MOD` MUST present a chooser of modification types and, on selection, add the corresponding section (if absent) and one empty rule row to it.
- **R-10.2** `FILTER` MUST behave per R-9.2.
- **R-10.3** Both actions MUST be visible without scrolling when the profile has few rules.
- **R-10.4** When no filter is present, an explanatory message MUST appear directly above these actions, informing the user that modifications apply to all requests and that a filter narrows the scope.

## 11. Behavior

- **R-11.1** Modifications MUST be applied to matching requests made by the browser, including subresource requests.
- **R-11.2** When multiple enabled profiles define the same header, the resolution order MUST be deterministic and documented.
- **R-11.3** A request header rule MUST override an existing header of the same name rather than appending a duplicate.
- **R-11.4** All profile and rule state MUST persist across popup close, browser restart, and extension update.
- **R-11.5** The toolbar button MUST indicate at a glance whether any modification is currently active.

## 12. Import / Export

- **R-12.1** Users MUST be able to export a profile to a portable text format, written to a local file or the clipboard.
- **R-12.2** Users MUST be able to create a profile by importing that format from a local file or pasted text.
- **R-12.3** Import MUST validate its input and report errors without corrupting existing profiles.
- **R-12.4** Import and export MUST operate entirely on-device and MUST NOT involve any network request.

## 13. Data and Storage

- **R-13.1** All profile, rule, and filter state MUST be stored exclusively in local browser storage on the user's device.
- **R-13.2** The extension MUST NOT transmit rule contents, profile contents, or usage data off-device under any circumstance.
- **R-13.3** The extension MUST function fully offline.
