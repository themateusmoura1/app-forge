# Mobile product-design non-negotiables

Research synthesis for AppForge contracts, builders, reviewers, and physical-phone checks. Last researched: 2026-07-16.

These are defaults for mobile product quality, not a reason to force one shell onto every product. Exceptions belong in the contract with a user-task reason.

## 1. Start with the mobile shell

Before listing features, define:

- The first-value moment: what useful outcome a new user reaches in the first session.
- The default launch destination: the highest-value place to resume, not a temporary overlay or composition modal.
- Top-level destinations: peer areas users revisit, not implementation categories.
- One primary action per top-level screen.
- The navigation depth: destinations, nested detail/edit screens, temporary modals, and how Back/Dismiss behaves.
- State restoration: which tab stack, scroll position, draft, filter, selection, recording, or upload state survives switching, backgrounding, failure, and relaunch.

The shell must make the app understandable before secondary settings, analytics, or explanations appear.

## 2. Persistent bottom navigation on phones

Use persistent labelled bottom navigation by default when a compact phone app has three to five frequently used peer destinations.

Non-negotiables:

- Items switch top-level destinations. They do not trigger Compose, Add, Scan, Record, or another one-off action.
- Use a concise text label with a familiar icon. Do not rely on icon recognition alone.
- Keep item order, labels, and meaning stable across the app.
- Make the selected destination obvious through more than colour alone.
- Keep frequent peer destinations visible; do not hide them in a hamburger or Contents menu merely to gain whitespace.
- Preserve the navigation stack and relevant state within each destination.
- A temporary full-screen task may cover the bar; routine nested navigation should not unpredictably remove it.
- Do not create empty destinations merely to reach three items. One- or two-destination, single-task, and hub-style products may justify another pattern.
- More than five peers requires restructuring, prioritisation, or a different navigation model; do not squeeze, horizontally scroll, or use a vague More item as a substitute for information architecture.
- On medium/expanded layouts, adapt the same destination model to a rail or sidebar where appropriate.

Why: Apple defines tab bars as navigation between top-level app sections. Material describes navigation bars as a common handheld control. NN/g finds visible tab/navigation bars discoverable for a small number of options and hidden menus less discoverable.

## 3. Hierarchy and visual craft

Every screen must answer, at a glance:

1. Where am I?
2. What matters here?
3. What can I do next?
4. What changed after I acted?

Non-negotiables:

- Give one action primary visual emphasis. Secondary actions remain available without competing.
- Prioritise content over chrome, while keeping frequent navigation visible.
- Use scale, spacing, alignment, contrast, and proximity to express hierarchy before adding containers.
- Use cards only when a boundary communicates a real independent object or action. Do not wrap every text block in a rounded rectangle.
- Establish a deliberate type scale, spacing rhythm, colour roles, surface roles, icon style, and interaction states. Default component-library styling is a starting point, not a finished visual system.
- Whitespace must clarify grouping or pacing; it must not hide poor information architecture.
- Motion explains navigation, continuity, status, or change. It is not ornamental delay and must respect reduced motion.
- Native conventions outrank visual novelty when novelty makes navigation, Back, Dismiss, selection, or controls harder to recognise.

## 4. Reach, touch, and gestures

- Keep frequent primary actions in a comfortably reachable area on phone layouts when the content model allows it.
- Minimum targets: 44×44 points on iOS and 48×48 dp on Android, including icon-only controls.
- Separate destructive and routine controls; do not place them where an imprecise thumb tap can cause loss.
- Provide a visible control or accessibility action for every gesture-only interaction.
- Do not require precision at screen edges or near system gesture regions.
- Test the primary journey one-handed on a physical phone; simulator pointer use does not reveal reach or grip problems.

## 5. Safe areas, keyboard, and adaptive layout

- Honour display cutouts, status/navigation/home-indicator areas, edge-to-edge insets, and software keyboards.
- A focused field and its validation, primary action, and dismissal path must remain visible or scrollable with the keyboard open.
- Avoid fixed-height layouts that break with longer copy, localisation, or font scaling.
- Test narrow and tall phones, a larger phone, supported orientations, and at least one larger-window class.
- On larger windows, adapt navigation and content structure instead of merely widening phone columns.
- Keep readable line lengths and alignment; do not stretch text across the full tablet width.

## 6. Onboarding and first value

- Ask only for information or consent required to deliver the first real value.
- Request permissions just in time, immediately before the related action, with a concise reason and a recovery path after denial.
- Prefer doing over explaining. Long walkthroughs are easily skipped and forgotten.
- Put help beside the unfamiliar action when it becomes relevant, and make it dismissible and retrievable.
- Use progressive disclosure: primary decisions now, advanced settings later.
- Do not front-load every privacy, AI, feature, or settings explanation. Give the essential promise and data consequence, then link to detail.
- A returning user should resume useful content or unfinished work, not replay onboarding or land on a temporary composer.

## 7. State, feedback, and recovery

- Every tap receives immediate visible feedback.
- Long work shows meaningful progress or status; do not use an unexplained frozen screen.
- Preserve typed drafts, recordings, uploads, edits, and prior saved state through recoverable failures.
- Error copy states what happened, what remains safe, and the next action.
- Put validation and recovery near the affected control.
- Empty states explain what belongs here and provide a direct route to the core action.
- Offline state distinguishes what still works from what requires a connection.
- Switching top-level destinations and returning should not reset work unexpectedly.

## 8. Accessibility is part of the shell

- Support font scaling/Dynamic Type without clipped, overlapping, or unreachable controls.
- Give interactive elements screen-reader names, roles, state, value, and a logical focus order.
- Meet platform/contract contrast requirements and never use colour alone for selection, status, validation, or destructive meaning.
- Respect reduced motion and system appearance.
- Ensure every workflow works without gesture-only or timed-only interaction.
- Test at least one large-text state and one screen-reader traversal of the primary flow.

## 9. Rendered acceptance evidence

Source review and compilation cannot establish mobile craft. For new apps and major redesigns, inspect rendered phone states before broadening scope.

Minimum evidence:

- First launch/onboarding.
- Default launch destination.
- Every top-level destination with selected navigation state.
- Primary action before, during, and after completion.
- Keyboard open.
- Sparse or empty content.
- Loading/processing.
- Permission denied or recoverable failure.
- Populated/long content.
- Dark mode.
- Large text.
- Background/resume with preserved state.
- Larger-window navigation adaptation when supported.

Phone review questions:

- Can a person identify purpose, location, and next action without reading a tutorial?
- Are the most-used destinations visible and predictably selectable?
- Does each destination feel distinct but part of one product?
- Can the primary journey be completed one-handed without awkward reach?
- Do keyboard, safe areas, long text, and localisation obscure anything?
- Does switching away and back preserve the expected stack and draft?
- Are errors recoverable without loss?
- Does visual hierarchy come from composition, or is the screen a uniform grid of cards and copy?
- Is the experience native and stateful enough to feel like an app rather than linked mock-up pages?

## Research basis

Primary platform guidance:

- Apple Human Interface Guidelines, Tab bars: https://developer.apple.com/design/human-interface-guidelines/tab-bars
- Apple Human Interface Guidelines, Accessibility: https://developer.apple.com/design/human-interface-guidelines/accessibility
- Apple Human Interface Guidelines, Layout: https://developer.apple.com/design/human-interface-guidelines/layout
- Apple Human Interface Guidelines, Motion: https://developer.apple.com/design/human-interface-guidelines/motion
- Material Design 3, Navigation bar: https://m3.material.io/components/navigation-bar/overview
- Material Design 3, Navigation rail: https://m3.material.io/components/navigation-rail/guidelines
- Android Developers, Responsive navigation: https://developer.android.com/develop/ui/views/layout/build-responsive-navigation
- Android Developers, Mobile layout and navigation patterns: https://developer.android.com/design/ui/mobile/guides/layout-and-content/layout-and-nav-patterns
- Android Developers, Layout basics and safe areas: https://developer.android.com/design/ui/mobile/guides/layout-and-content/layout-basics
- Android Developers, Accessibility: https://developer.android.com/design/ui/mobile/guides/foundations/accessibility

Usability research:

- Nielsen Norman Group, Basic Patterns for Mobile Navigation: https://www.nngroup.com/articles/mobile-navigation-patterns/
- Nielsen Norman Group, Progressive Disclosure: https://www.nngroup.com/articles/progressive-disclosure/
- Nielsen Norman Group, Onboarding Tutorials vs. Contextual Help: https://www.nngroup.com/articles/onboarding-tutorials/
- Nielsen Norman Group, Visual Design Principles: https://www.nngroup.com/articles/principles-visual-design/
- Nielsen Norman Group, Error-Message Guidelines: https://www.nngroup.com/articles/error-message-guidelines/
