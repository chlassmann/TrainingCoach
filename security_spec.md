# Trainingscoach Firestore Security Specification (Phase 0)

## 1. Data Invariants

1. **Strict Owner Isolation (PII & Training Data):** Every workspace (`/users/{userId}`), table (`/users/{userId}/tables/{tableId}`), and row chunk (`/users/{userId}/tables/{tableId}/chunks/{chunkId}`) belongs exclusively to a single verified Firebase Auth user (`request.auth.uid == userId && request.auth.token.email_verified == true`). No user may read, list, create, update, or delete another user's workspace or subcollections.
2. **Master Gate Relational Integrity:** A `TableMeta` document cannot be created unless its parent `UserWorkspace` exists and has `ownerId == request.auth.uid`. A `TableChunk` document cannot be created unless its parent `TableMeta` exists and has `ownerId == request.auth.uid`. Reads, updates and deletes do not repeat this parent lookup (each lookup is a billed read, 2026-12-31): they are owner-bound by the path (`isOwner(userId)`) and the stored `ownerId`.
3. **Zero Shadow Fields & Strict Shapes:** Every `create` enforces both `hasAll(...)` and `hasOnly(...)`. Every `update` invokes `isValid[Entity](...)` and restricts changed keys via `affectedKeys().hasOnly(...)` in named action branches.
4. **Immutable Ownership & Temporal Integrity:** `ownerId`, `tableId`, `chunkIndex`, and `createdAt` are immutable after creation. `createdAt == request.time` on create; `updatedAt == request.time` on create and update.
5. **Bounded Collections & IDs (Denial-of-Wallet Guard):** Every document ID matches `^[a-zA-Z0-9_\-]+$` (`<= 128` chars). `headers` is capped at `<= 80` items; `rows` is capped at `<= 150` map entries per chunk. Every string field carries an explicit `.size()` bound.
6. **No Blanket Collection Listing:** `/users` denies `list` completely. `allow list` on `tables` and `chunks` explicitly validates `resource.data.ownerId == request.auth.uid` (and `resource.data.tableId == tableId` on chunks).

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Attack Vector | Target Path | Adversarial Payload / Condition | Expected Result |
|---|---|---|---|---|
| 1 | **Unauthenticated Read/Write** | `/users/u1` | `auth = null`, `get` or `create` | `PERMISSION_DENIED` |
| 2 | **Unverified Email Write** | `/users/u1` | `auth.uid = "u1"`, `email_verified = false`, valid workspace payload | `PERMISSION_DENIED` |
| 3 | **Cross-User PII Read** | `/users/u2` | `auth.uid = "u1"` (`email_verified = true`), `get /users/u2` | `PERMISSION_DENIED` |
| 4 | **Blanket User List Scrape** | `/users` | `auth.uid = "u1"`, `list /users` | `PERMISSION_DENIED` |
| 5 | **Identity Spoofing on Create** | `/users/u1/tables/Sets` | `auth.uid = "u1"`, `{ ownerId: "u2", tableName: "Sets", ... }` | `PERMISSION_DENIED` |
| 6 | **Shadow Field Injection (Ghost Field)** | `/users/u1` | `auth.uid = "u1"`, valid fields + `{ isAdmin: true }` | `PERMISSION_DENIED` |
| 7 | **ID Poisoning (>128 chars / invalid chars)** | `/users/u1/tables/../../etc` or 150-char ID | `create` with invalid `tableId` | `PERMISSION_DENIED` |
| 8 | **Orphaned Subcollection Write** | `/users/u1/tables/Sets/chunks/c_0000` | Parent `/users/u1/tables/Sets` does not exist | `PERMISSION_DENIED` |
| 9 | **Client Timestamp Forgery** | `/users/u1` | `createdAt: "2020-01-01T00:00:00Z"` instead of `serverTimestamp()` (`request.time`) | `PERMISSION_DENIED` |
| 10 | **Immutable Field Tampering** | `/users/u1/tables/Sets` | `update` modifying `ownerId` or `createdAt` | `PERMISSION_DENIED` |
| 11 | **Array / Value Poisoning (Denial of Wallet)** | `/users/u1/tables/Sets/chunks/c_0000` | `rows` list with 151 items or non-map first element `["evil"]` | `PERMISSION_DENIED` |
| 12 | **Table ID Mismatch on Chunk** | `/users/u1/tables/Sets/chunks/c_0000` | `tableId: "Config"` inside `/tables/Sets/chunks/c_0000` | `PERMISSION_DENIED` |
