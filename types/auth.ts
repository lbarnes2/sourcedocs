import type { Role } from "@/lib/auth/roles";

export interface StoredUser {
  id: string;
  /** Organisation the account belongs to (see lib/auth/organisations.ts). */
  orgId: string;
  /** Lower-cased. */
  email: string;
  name: string;
  role: Role;
  passwordHash: string;
  active: boolean;
  mustChangePassword: boolean;
  failedLogins: number;
  /** Sessions signed with an older number are refused: bumped to sign the account out everywhere. */
  sessionVersion: number;
  /** ISO time; logins are refused until then. */
  lockedUntil: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UsersFile {
  version: 1;
  users: StoredUser[];
}

/** Who last saved a document. Set by the server from the session; the name is kept as it was then. */
export interface SavedBy {
  id: string;
  name: string;
}

/** What the browser is told about the signed-in user. */
export interface CurrentUser {
  id: string;
  orgId: string;
  email: string;
  name: string;
  role: Role;
  mustChangePassword: boolean;
}

/** An account as shown to admins on the Users screen. */
export interface ManagedUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  active: boolean;
  mustChangePassword: boolean;
  locked: boolean;
  createdAt: string;
  updatedAt: string;
}
