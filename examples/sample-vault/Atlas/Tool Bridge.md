---
created: 2026-06-02
updated: 2026-08-13
source: sample
tags: [atlas, architecture]
---
# Tool Bridge
Authenticated HTTP endpoint the room calls for tools. 200 means a real answer; anything else means "core unavailable". Part of [[Atlas Core]]. Every call should land in the [[Event Log]].
