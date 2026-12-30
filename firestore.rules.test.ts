/**
 * Trainingscoach Firestore Security Rules — Dirty Dozen Verification Spec
 * Verifies the 12 adversarial payloads from security_spec.md and valid owner operations.
 * Run against Firebase Emulator Suite when available, or inspect static rule invariants via ESLint.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  op: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: { uid: string; email: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED' | 'ALLOW';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated read on user workspace is denied',
    op: 'get',
    path: '/users/user_a',
    auth: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Unverified email cannot create workspace',
    op: 'create',
    path: '/users/user_a',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: false },
    payload: {
      ownerId: 'user_a',
      email: 'a@example.com',
      displayName: 'User A',
      storageMode: 'firestore',
      sourceSheetId: '',
      sourceSheetTitle: '',
      tabCount: 0,
      schemaVersion: 1,
      createdAt: '__REQUEST_TIME__',
      updatedAt: '__REQUEST_TIME__',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Cross-user PII read on another user workspace is denied',
    op: 'get',
    path: '/users/user_b',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Blanket list query on /users collection is denied',
    op: 'list',
    path: '/users',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Identity spoofing via mismatched ownerId on table create is denied',
    op: 'create',
    path: '/users/user_a/tables/Sets',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    payload: {
      ownerId: 'user_b',
      tableName: 'Sets',
      headers: ['Set_ID'],
      rowCount: 0,
      chunkCount: 0,
      chunkSize: 150,
      createdAt: '__REQUEST_TIME__',
      updatedAt: '__REQUEST_TIME__',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Shadow field (isAdmin) injection on workspace create is denied',
    op: 'create',
    path: '/users/user_a',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    payload: {
      ownerId: 'user_a',
      email: 'a@example.com',
      displayName: 'User A',
      storageMode: 'firestore',
      sourceSheetId: '',
      sourceSheetTitle: '',
      tabCount: 0,
      schemaVersion: 1,
      createdAt: '__REQUEST_TIME__',
      updatedAt: '__REQUEST_TIME__',
      isAdmin: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'ID poisoning with oversized tableId (>128 chars) is denied',
    op: 'create',
    path: `/users/user_a/tables/${'A'.repeat(150)}`,
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    payload: {
      ownerId: 'user_a',
      tableName: 'Sets',
      headers: ['Set_ID'],
      rowCount: 0,
      chunkCount: 0,
      chunkSize: 150,
      createdAt: '__REQUEST_TIME__',
      updatedAt: '__REQUEST_TIME__',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Orphaned chunk write without existing parent TableMeta is denied',
    op: 'create',
    path: '/users/user_a/tables/MissingTab/chunks/c_0000',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    payload: {
      ownerId: 'user_a',
      tableId: 'MissingTab',
      chunkIndex: 0,
      rows: [],
      createdAt: '__REQUEST_TIME__',
      updatedAt: '__REQUEST_TIME__',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Client-forged createdAt timestamp is denied',
    op: 'create',
    path: '/users/user_a',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    payload: {
      ownerId: 'user_a',
      email: 'a@example.com',
      displayName: 'User A',
      storageMode: 'firestore',
      sourceSheetId: '',
      sourceSheetTitle: '',
      tabCount: 0,
      schemaVersion: 1,
      createdAt: '2020-01-01T00:00:00.000Z',
      updatedAt: '__REQUEST_TIME__',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Immutable ownerId / createdAt modification on TableMeta update is denied',
    op: 'update',
    path: '/users/user_a/tables/Sets',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    payload: {
      ownerId: 'user_b',
      updatedAt: '__REQUEST_TIME__',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Chunk array poisoning (>150 rows or non-map element) is denied',
    op: 'create',
    path: '/users/user_a/tables/Sets/chunks/c_0000',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    payload: {
      ownerId: 'user_a',
      tableId: 'Sets',
      chunkIndex: 0,
      rows: ['not-a-map'],
      createdAt: '__REQUEST_TIME__',
      updatedAt: '__REQUEST_TIME__',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Chunk tableId mismatch against parent path variable is denied',
    op: 'create',
    path: '/users/user_a/tables/Sets/chunks/c_0000',
    auth: { uid: 'user_a', email: 'a@example.com', email_verified: true },
    payload: {
      ownerId: 'user_a',
      tableId: 'Config',
      chunkIndex: 0,
      rows: [],
      createdAt: '__REQUEST_TIME__',
      updatedAt: '__REQUEST_TIME__',
    },
    expected: 'PERMISSION_DENIED',
  },
];
