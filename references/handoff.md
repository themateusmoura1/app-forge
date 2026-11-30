# AppForge review handoff

Use this after a RED that remains below the configured stop threshold. The
state tool creates a `pending` handoff bound to the immutable review packet's
path and SHA-256.

## Delivery

1. Read `handoff.packetPath` and `handoff.packetSha256` from
   `appforge/progress.json`.
2. Use the available agent-messaging mechanism to send the configured builder:
   the contract, packet path, exact SHA-256, complete packet contents, and the
   instruction to resolve every finding ID. Do not send only the Telegram
   summary.
3. Only after the agent-message call succeeds, record delivery:

   ```bash
   node "$STATE_TOOL" update --root "$PROJECT_ROOT" --event-type handoff-delivered --phase handoff \
     --handoff-status delivered --packet-sha256 "<exact-sha256>" \
     --delivered-by Aiko --message "Full review packet delivered to Takumi"
   ```

Telegram delivery is not builder delivery. `notification.last.status` confirms
only the configured update channel.

## Builder acknowledgment

The configured builder must make the acknowledgment as their first action. The
planner must not acknowledge on the builder's behalf:

```bash
node "$STATE_TOOL" update --root "$PROJECT_ROOT" --event-type build-started --phase build \
  --handoff-status acknowledged --packet-sha256 "<exact-sha256>" \
  --acknowledged-by Takumi --attempt 2 --status in_progress \
  --message "Takumi received the complete review packet and started remediation"
```

The state tool rejects a wrong hash, acknowledgment before delivery, a builder
name that does not match the configured builder, and any remediation or higher
attempt before acknowledgment.

The dashboard and `progress.json` distinguish `pending`, `delivered`,
`acknowledged`, and `escalated`. An `escalated` packet reached the configured
RED threshold and goes to the user instead of starting another remediation.
