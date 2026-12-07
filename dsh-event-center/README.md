# @fateironist/dsh-event-center

Generic event center for DSH.

- Name-based pub/sub: subscribe by event name prefix, `*` receives all.
- Exclusive lock: one consumer per name prefix, atomic race resolution.
- Broadcast only — consumers needing queue mode implement it themselves.

## Status

Initial directory scaffold only — implementation pending.
