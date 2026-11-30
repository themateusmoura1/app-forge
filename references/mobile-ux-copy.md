# Mobile UX copy

Use this reference whenever AppForge creates or changes user-facing text. It is
a mobile-specific adaptation of the workspace Humanizer skill (v2.1.1), which
is MIT-licensed and based on Wikipedia's "Signs of AI writing" guide.

## Contents

- Priority and voice
- Human writing rules
- Mobile patterns
- Builder and reviewer passes
- Examples

## Priority

Judge copy in this order:

1. The user understands the current state and the next action.
2. Privacy, permissions, money, data loss, and destructive effects are exact.
3. The text is brief enough for the screen and accessible text sizes.
4. The wording sounds like this product rather than a generic assistant.

Personality never outranks clarity or trust.

## Establish the voice

Use the contract, current app, and supplied screenshots to write one voice
sentence, for example: "Quiet, warm, and direct; never clinical, mystical, or
salesy." Also record product nouns that must stay consistent and terms to avoid.
Ask the user only when the references support materially different directions.

For a new app, review all product copy. For an existing app, review the changed
flow and its directly connected loading, empty, error, success, permission, and
confirmation states. Do not turn a focused patch into an app-wide rewrite.

## Write like a person, not a chatbot

- Prefer concrete facts and actions over claims such as "seamless," "powerful,"
  "transformative," "pivotal," "enhanced," or "intuitive."
- Prefer simple constructions such as "is," "has," and "can." Remove filler,
  abstract significance, superficial `-ing` phrases, and vague attribution.
- Avoid forced groups of three, synonym cycling, "not just X, but Y," em-dash
  chains, title-case prose, emoji decoration, and generic upbeat conclusions.
- Remove chatbot residue such as "Great question," "Of course," "I hope this
  helps," and "Let me know" unless dialogue is deliberately part of the product.
- Keep nouns stable. If the product calls something a "page," do not rotate
  between "entry," "note," "reflection," and "memory" for variety.
- Add warmth through specific word choice and timing, not hype, tangents, jokes,
  fake intimacy, or a claim that the software has human feelings.

The general Humanizer encourages first-person opinion, mixed feelings, and some
messiness for long-form writing. Do not import those techniques into utility UI,
permissions, errors, safety copy, or transactional flows. Use first person only
when the established product voice has a clearly defined speaker.

## Mobile patterns

- Buttons name the action: "Save page," "Try again," or "Delete recording."
  Avoid vague labels such as "Continue" when the result is consequential.
- Headings orient. Supporting text explains only what the heading and controls
  cannot. Do not repeat the same sentence in three forms.
- Empty states say what is absent and offer a useful first action without
  scolding the user.
- Loading states name the real work when waiting may be noticeable.
- Errors say what happened, whether the user's work is safe, and the next step.
  Never blame the user or promise recovery the app cannot guarantee.
- Success messages confirm the completed action. Skip generic celebration.
- Permission copy explains the benefit, the data involved, and what still works
  after denial before the operating-system prompt appears.
- Authentication, privacy, payment, deletion, and AI copy names the actual
  consequence and destination. Do not soften a risky action with personality.
- AI features distinguish a draft, suggestion, or inference from a fact. State
  when the user keeps control and avoid implying certainty or human judgment.
- Check truncation, wrapping, keyboard overlap, screen-reader labels, dynamic
  text sizes, and translation expansion on the rendered interface.

## Builder pass

1. Inventory every new or changed visible string and its adjacent states.
2. Draft from the user goal and contract voice, not from placeholder copy.
3. Scan for generic AI patterns and replace them with concrete language.
4. Read the flow aloud in screen order. Remove repetition and abrupt tone shifts.
5. Render the states and verify fit at a representative larger text size.
6. Hand Satoru the copy inventory, screenshots, and any platform/legal text that
   was intentionally preserved.

## Reviewer pass

Review the words as part of the interaction. Source-only review is insufficient.
When `ux-copy` is configured, cover every declared copy surface and record
rendered evidence. Batch findings and tie each one to a user consequence.

Fail copy for material problems such as:

- the next action or consequence is ambiguous;
- privacy, permission, AI, payment, deletion, or recovery language is inaccurate;
- the app uses generic AI/promotional filler instead of the agreed voice;
- the same object has conflicting names;
- an error omits the state of the user's work or a real recovery action;
- copy is truncated, inaccessible, or hidden by the interface.

Do not fail clear copy for taste alone. Suggest optional polish separately; a RED
requires a contract, comprehension, trust, consistency, accessibility, or fit
problem.

## Examples

Generic AI copy:

> Unlock the transformative power of AI to seamlessly shape your thoughts.

Human mobile copy:

> Let AI shape a draft. You choose what to keep.

Generic error:

> Something went wrong. Please try again later.

Recoverable error:

> We couldn't save this page. Your draft is still here. Try again.
