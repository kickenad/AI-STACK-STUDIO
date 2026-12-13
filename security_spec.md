# Security Specification — AI Stack Studio Firestore Rules

## 1. Core Data Invariants
1. **Owner Isolation**: User profiles (`/users/{uid}`), saved stacks, stack versions, and SVG diagrams can only be read or written by the authenticated verified owner (`request.auth.uid == uid`), never by other signed-in users.
2. **Immutable History**: Stack versions (`/users/{uid}/stacks/{stackId}/versions/{versionId}`) are append-only snapshots (`allow update: if false;`) and must reference an existing parent stack (`exists(...)`).
3. **Master Gate Team Access**: Access to `/workspaces/{workspaceId}/stacks/{stackId}` strictly requires an active membership document at `/workspaces/{workspaceId}/members/$(request.auth.uid)`. Write operations require `role in ['owner', 'editor']`.
4. **Admin Isolation**: Only verified admins (`exists(/databases/$(database)/documents/admins/$(request.auth.uid))` or verified bootstrap admin email) may create, update, or delete `/providerAlerts/{alertId}` or `/admins/{uid}`.
5. **Strict Schema & Bounds**: Every string field enforces `.size()` bounds matching `firebase-blueprint.json`, every ID matches `^[a-zA-Z0-9_\\-]+$` with `size <= 128`, every array enforces `.size() <= 12`, and every write validates exact keys (`hasAll` + `hasOnly` on create, `affectedKeys().hasOnly` on update).

## 2. Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Cross-user profile read**: User B attempts `get(/users/userA)` -> DENIED (PII isolation).
2. **Unverified email write**: User with `email_verified: false` attempts `create(/users/uid/stacks/s1)` -> DENIED.
3. **Owner spoofing**: User A creates stack under `/users/userA/stacks/s1` with `ownerId: "userB"` -> DENIED.
4. **Shadow field injection**: User A creates stack with valid fields plus `plan: "team"` or `isAdmin: true` -> DENIED (`keys().hasOnly(...)`).
5. **Oversized SVG DoS**: User A writes `svgMarkup` of 500,000 bytes (>250,000 limit) -> DENIED.
6. **ID poisoning**: User A creates stack with doc ID containing slashes/spaces or >128 chars -> DENIED (`isValidId`).
7. **Orphaned version snapshot**: User A creates `/users/userA/stacks/nonexistent/versions/v1` -> DENIED (`exists(parentStack)`).
8. **Immutable version tampering**: User A attempts `update` on `/users/userA/stacks/s1/versions/v1` -> DENIED.
9. **Viewer privilege escalation**: Workspace `viewer` attempts to create or update `/workspaces/ws1/stacks/st1` -> DENIED.
10. **Self-promotion in workspace**: Workspace `editor` attempts to update their own `/workspaces/ws1/members/editorUid` `role` to `"owner"` -> DENIED.
11. **Non-admin alert spoofing**: Standard user creates `/providerAlerts/a1` -> DENIED.
12. **Timestamp forgery**: User creates stack with backdated `createdAt` instead of `request.time` -> DENIED.
