# CueRoom Security Specification

## 1. Data Invariants
- A user profile (`/users/{userId}`) can only be read or written by the verified owner matching `userId`.
- A room (`/rooms/{roomId}`) must use an exact 6-character uppercase alphanumeric ID matching `code`, and `hostId` is immutable after creation.
- Rooms cannot be globally listed; `list` queries are strictly constrained to `resource.data.hostId == request.auth.uid`.
- Public questions (`/rooms/{roomId}/questions/{questionId}`) never contain answer keys and are readable only by the room host or joined contestants.
- Private answer keys (`/rooms/{roomId}/questionKeys/{questionId}`) are readable and writable exclusively by the room host.
- Contestants (`/rooms/{roomId}/players/{playerId}`) cannot self-assign points, decrement `violations`, skip strike 1, or reverse `status: 'forfeited'`.
- Answers (`/rooms/{roomId}/answers/{answerId}`) use deterministic ID `{questionIndex}_{uid}`, are strictly immutable once created, require `room.status == 'question_active'`, block `forfeited` players, and enforce `submittedAt == request.time`.
- Once a room reaches `status: 'finished'`, no further updates are permitted (terminal state locking).

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Email Spoof / Unverified User**: Unverified token (`email_verified: false`) attempts to create `/rooms/ABC123`. Expected: `PERMISSION_DENIED`.
2. **PII Leak**: Contestant B attempts `get` on `/users/{hostUid}`. Expected: `PERMISSION_DENIED`.
3. **Room Enumeration**: Any signed-in user attempts unfiltered `list` on `/rooms`. Expected: `PERMISSION_DENIED`.
4. **Answer Key Peek**: Joined contestant attempts `get` or `list` on `/rooms/ABC123/questionKeys/q1`. Expected: `PERMISSION_DENIED`.
5. **Shadow Field Injection**: Host creates room with extra ghost key `isOfficial: true`. Expected: `PERMISSION_DENIED`.
6. **Score Spoofing**: Contestant updates own player doc setting `score: 99999`. Expected: `PERMISSION_DENIED`.
7. **Forfeit Bypass**: Forfeited contestant attempts to update own `status` back to `'active'` or `violations` to `0`. Expected: `PERMISSION_DENIED`.
8. **Strike Skip / Decrement**: Active contestant sets `violations: 2` directly from `0` or decrements `1 -> 0`. Expected: `PERMISSION_DENIED`.
9. **Forfeited Answer Submission**: Forfeited contestant attempts to create `/rooms/ABC123/answers/0_{uid}`. Expected: `PERMISSION_DENIED`.
10. **Duplicate / Spoofed Answer ID**: Contestant attempts to create `/rooms/ABC123/answers/0_otherUid` or mutate an existing answer. Expected: `PERMISSION_DENIED`.
11. **Timestamp Forgery**: Contestant submits answer with backdated `submittedAt` to fake fastest response time. Expected: `PERMISSION_DENIED`.
12. **Terminal State Reopen**: Host attempts to change room `status` from `'finished'` back to `'lobby'`. Expected: `PERMISSION_DENIED`.

## 3. Master Source of Truth Relationships
- `/rooms/{roomId}` is the Master Gate for `questions`, `questionKeys`, `players`, and `answers`.
- Host privileges derive exclusively from `get(/databases/$(database)/documents/rooms/$(roomId)).data.hostId == request.auth.uid`.
- Joined player privileges derive from `exists(/databases/$(database)/documents/rooms/$(roomId)/players/$(request.auth.uid))`.
