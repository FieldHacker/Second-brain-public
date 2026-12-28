---
created: 2026-04-10
updated: 2026-05-13
source: sample
tags: [atlas, architecture]
---
# Atlas Core
Runs memory, web search, calendar and the [[Tool Bridge]]. Where it should live is still open: [[Home Server Choice]].

## Memory
Its own store, [[Atlas Memory]], separate from my notes.

## Failure rule
A slow or broken tool must never stop a basic conversation.
## Interfaces
Every tool sits behind the [[Tool Bridge]] with a timeout.

## Scheduling
Timers and [[Reminders]] survive a restart.

## Testing
Replay recorded sessions from the [[Event Log]].
