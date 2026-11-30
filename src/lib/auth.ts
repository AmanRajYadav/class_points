import { useEffect, useState } from "react";
import { FunctionsHttpError, isAuthRetryableFetchError, Session } from "@supabase/supabase-js";
import { wait } from "./retry";
import { AUTH_STORAGE_KEY, supabase } from "./supabase";

/**
 * Accounts.
 *
 * Nobody types an email. A username is turned into an internal address that
 * only Supabase Auth ever sees, so students with no inbox can still have real
 * logins and there are no confirmation links to chase.
 *
 * Authority does not come from being signed in. Every write policy asks the
 * database for a role off a profiles row only the head can create — so an
 * account without a profile can sign in and see precisely what a logged-out
 * visitor sees.
 *
 * There are four roles, and the split between them is the whole point: a hired
 * subject teacher runs their lessons and touches nothing else.
 *
 *   admin    the head of the institution. Everything.
 *   editor   the day-to-day: roster, game links, and all of the below.
 *   teacher  points and the register.
 *   student  no writes beyond their own game sessions.
 */

/**
 * The address carries the role, so an account says what it is on its face.
 * None of these domains can receive mail — that is deliberate: no inbox to
 * compromise, no confirmation link to chase.
 */
export const ROLE_DOMAIN: Record<Role, string> = {
  admin: "admin.fluence.local",
  editor: "editor.fluence.local",
  teacher: "teacher.fluence.local",
  student: "students.fluence.local",
};

/** Usernames are the visible identity, so keep them predictable. */
export const normaliseUsername = (raw: string): string =>
  raw.trim().toLowerCase().replace(/\s+/g, "");

/**
 * A bare username is a student — eleven of the thirteen accounts, and the only
 * people who should never have to remember a domain. Staff type their address
 * in full, which is unambiguous and is what `signIn` passes through untouched.
 */
export const usernameToEmail = (username: string, role: Role = "student"): string =>
  `${normaliseUsername(username)}@${ROLE_DOMAIN[role]}`;

export const USERNAME_RULE = /^[a-z0-9][a-z0-9._-]{2,19}$/;

export const validateUsername = (raw: string): string | null => {
  const u = normaliseUsername(raw);
  if (u.length < 3) return "At least 3 characters.";
  if (u.length > 20) return "At most 20 characters.";
  if (!USERNAME_RULE.test(u)) return "Letters and numbers only (dots, dashes and underscores allowed).";
  return null;
};

export type Role = "admin" | "editor" | "teacher" | "student";

/** How a role is described to the person holding it. */
export const ROLE_LABEL: Record<Role, string> = {
  admin: "Head of institution",
  editor: "Editor",
  teacher: "Teacher",
  student: "Student",
};

/** What each role can actually reach, in one line, for the profile screen. */
export const ROLE_SCOPE: Record<Role, string> = {
  admin: "Full access, including accounts and settings",
  editor: "Roster and game links — everything except accounts and settings",
  teacher: "Points and attendance",
  student: "Your own profile and games",
};

export interface Profile {
  id: string;
  username: string;
  studentId: string | null;
  role: Role;
  createdAt: string;
}

/**
 * Who this account is, or "unknown" when the question never got an answer.
 *
 * The two must not be confused. A lost request used to come back as "this
 * account is nobody", and the app behaved as if the person had signed out: the
 * teacher's buttons vanished mid-class, and a child halfway through scanning
 * lost every page, because the homework screen was taken away underneath them.
 */
async function loadProfile(userId: string): Promise<Profile | null | "unknown"> {
  // Nobody to ask as, while the sign-in cannot be renewed.
  const { data: before } = await supabase.auth.getSession();
  if (before.session?.user.id !== userId) return "unknown";

  const { data, error } = await supabase
    .from("profiles")
    .select("id,username,student_id,role,created_at")
    .eq("id", userId)
    .maybeSingle();

  if (error) return "unknown";
  if (!data) {
    // Sent as a visitor (see requireSignIn), this finds nothing for anybody.
    const { data: auth } = await supabase.auth.getSession();
    return auth.session?.user.id === userId ? null : "unknown";
  }
  return {
    id: data.id,
    username: data.username,
    studentId: data.student_id,
    role: data.role,
    createdAt: data.created_at,
  };
}

// The last profile read on this device, so a signed-in person is recognised at
// once and without internet. It only decides which buttons are drawn; the
// database checks the real role on every write.
const PROFILE_KEY = "classpoints_profile_v1";

const rememberProfile = (profile: Profile | null) => {
  try {
    if (profile) localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    else localStorage.removeItem(PROFILE_KEY);
  } catch {
    /* private mode: it will simply be read again */
  }
};

const rememberedProfile = (userId: string): Profile | null => {
  try {
    const saved = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? "null") as Profile | null;
    return saved && saved.id === userId && typeof saved.role === "string" ? saved : null;
  } catch {
    return null;
  }
};

/**
 * The account this device is signed in to, read straight from storage.
 *
 * Supabase reports "no session" when the hourly token has run out and the
 * internet is too weak to renew it, although the sign-in is still there and
 * starts working again by itself. Only a real sign-out clears the storage.
 */
const storedUserId = (): string | null => {
  try {
    const saved = JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) ?? "null");
    return typeof saved?.user?.id === "string" ? saved.user.id : null;
  } catch {
    return null;
  }
};

const PROFILE_RETRY_MS = [1000, 3000, 8000, 20000];

export function useSession() {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [ready, setReady] = useState(false);
  /** Signed in on this device, but not known yet as whom. */
  const [checking, setChecking] = useState(() => {
    const userId = storedUserId();
    return userId !== null && rememberedProfile(userId) === null;
  });

  useEffect(() => {
    let active = true;
    let retryTimer: number | null = null;
    /** Whose profile is on screen. */
    let shownFor: string | null = null;
    /** Counts sign-in changes, so a slow answer about an earlier one is ignored. */
    let turn = 0;

    const read = async (userId: string, mine: number, attempt: number) => {
      const found = await loadProfile(userId);
      if (!active || mine !== turn) return;

      if (found === "unknown") {
        // Keep whatever is on screen, and ask again.
        setReady(true);
        const wait = PROFILE_RETRY_MS[Math.min(attempt, PROFILE_RETRY_MS.length - 1)];
        retryTimer = window.setTimeout(() => void read(userId, mine, attempt + 1), wait);
        return;
      }
      setProfile(found);
      rememberProfile(found);
      setChecking(false);
      setReady(true);
    };

    const apply = (next: Session | null, signedOut: boolean) => {
      if (!active) return;
      const mine = ++turn;
      if (retryTimer) window.clearTimeout(retryTimer);
      retryTimer = null;
      setSession(next);

      const userId = next?.user.id ?? (signedOut ? null : storedUserId());
      if (!userId) {
        shownFor = null;
        setProfile(null);
        rememberProfile(null);
        setChecking(false);
        setReady(true);
        return;
      }

      if (userId !== shownFor) {
        shownFor = userId;
        const known = rememberedProfile(userId);
        setProfile(known);
        setChecking(known === null);
        if (known) setReady(true);
      }
      // Without a working session the profile cannot be read: every account
      // may only read its own. Supabase announces it when the token is renewed.
      if (next) void read(userId, mine, 0);
      else setReady(true);
    };

    // Reports the current state straight away (INITIAL_SESSION), then every
    // change. Deferred, because Supabase must not be called from inside it.
    const { data: sub } = supabase.auth.onAuthStateChange((event, next) => {
      window.setTimeout(() => apply(next, event === "SIGNED_OUT"), 0);
    });

    return () => {
      active = false;
      if (retryTimer) window.clearTimeout(retryTimer);
      sub.subscription.unsubscribe();
    };
  }, []);

  const role = profile?.role ?? null;

  return {
    session,
    profile,
    ready,
    checking,
    /**
     * These decide which controls are drawn; the database decides what
     * actually saves, and it checks the same three predicates by the same
     * names (`is_admin`, `can_manage`, `can_teach` in 09_roles.sql).
     *
     * Three booleans rather than one `isTeacher`, because the old single flag
     * meant "can do everything" — reusing it for a hire would have handed them
     * the roster, the accounts and the trophy period along with their lessons.
     */
    isAdmin: role === "admin",
    canManage: role === "admin" || role === "editor",
    canTeach: role === "admin" || role === "editor" || role === "teacher",
    isStudent: role === "student",
    studentId: profile?.studentId ?? null,
  };
}

// ---------------------------------------------------------------------------
// Signing in
// ---------------------------------------------------------------------------

export interface SignInFailure {
  message: string;
  /**
   * The name or password really was wrong. Only these count towards the wait
   * between tries. A dropped connection used to count too: a student on weak
   * internet was told the name was wrong, and after a few tries was locked out
   * for up to five minutes, sometimes just before 4 pm.
   */
  wrong: boolean;
}

const UNREACHABLE: SignInFailure = {
  message: "The internet is weak or the server is busy. Your name may be right. Try again in a moment.",
  wrong: false,
};

const friendly = (message: string): string => {
  const m = message.toLowerCase();
  if (m.includes("invalid login credentials")) return "That username or password is not right.";
  if (m.includes("email not confirmed")) return "That account still needs confirming in Supabase.";
  if (m.includes("rate limit") || m.includes("too many")) {
    return "Too many attempts. Wait a minute before trying again.";
  }
  return message;
};

/**
 * One sign-in for everybody.
 *
 * There is no separate staff door, because there is nothing to distinguish at
 * this point: your role is a row on your profile, read after the session
 * exists.
 *
 * Everybody types their name. Splitting the roles onto their own domains was
 * right for the database and wrong here — it meant a bare username only ever
 * resolved to the students domain, so the head typing "aman" got "that
 * username or password is not right", which is indistinguishable from a wrong
 * password. Usernames are globally unique, so the database resolves the name
 * to its address; the students domain is only a fallback for when that call
 * cannot be made.
 *
 * An address typed in full is still passed through untouched.
 *
 * The teacher's address used to be a build-time constant, which meant a
 * project whose owner signed up under any other address got "that password is
 * not right" forever, with no way to tell it apart from a genuinely wrong
 * password. Nothing is hardcoded now.
 */
export async function signIn(identifier: string, password: string): Promise<SignInFailure | null> {
  const id = identifier.trim();
  const email = id.includes("@") ? id.toLowerCase() : await resolveUsername(id);
  if (email === null) return UNREACHABLE;

  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (!error) return null;
  // `unknown`, or the type guard leaves nothing for the lines below.
  const cutOff = isAuthRetryableFetchError(error as unknown);
  if (cutOff || (error.status ?? 0) >= 500) return UNREACHABLE;
  return {
    message: friendly(error.message),
    wrong: error.message.toLowerCase().includes("invalid login credentials"),
  };
}

/**
 * Username to internal address.
 *
 * Falls back to the students domain for a name the database does not know: it
 * is where most accounts live, and a project that has not run
 * 11_username_login.sql yet still signs students in exactly as before. Answers
 * null if the database could not be asked.
 */
async function resolveUsername(username: string): Promise<string | null> {
  const { data, error } = await supabase.rpc("email_for_username", {
    p_username: normaliseUsername(username),
  });
  if (!error && typeof data === "string" && data.includes("@")) return data.toLowerCase();

  // Not being able to ask is not the same as there being no such name. Guessing
  // here told a teacher on weak internet that the password was wrong. PGRST202
  // is a project where the function was never installed.
  if (error && error.code !== "PGRST202") return null;
  return usernameToEmail(username);
}

/**
 * A student signs in with just their name (Aman, 20 Nov 2026: "student could
 * just put their name and login"). The student-login Edge Function checks the
 * name is a student still in the class and returns a one-time token; staff are
 * never served there and keep their passwords.
 */
export async function signInByName(username: string): Promise<SignInFailure | null> {
  // Twice, with a new token each time: a token works once, so when the answer
  // to the second step is lost, the first step has to be done again.
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await wait(1200);

    const { data, error } = await supabase.functions.invoke("student-login", {
      body: { username: normaliseUsername(username) },
    });
    if (error instanceof FunctionsHttpError && error.context?.status === 404) {
      return { message: "No student login with this name. Check the spelling, or ask Sir.", wrong: true };
    }
    if (error || !data?.token_hash) continue;

    const { error: failed } = await supabase.auth.verifyOtp({ token_hash: data.token_hash, type: "magiclink" });
    if (!failed) return null;
  }
  return UNREACHABLE;
}

/**
 * Signs out this device only.
 *
 * Supabase's own default signs the account out everywhere, so locking the app
 * on one phone also ended the session on the laptop, and the next points
 * marked there were refused.
 */
export async function signOut(): Promise<void> {
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (!error || !storedUserId()) return;

  // No internet, and the token has run out: Supabase leaves the sign-in where
  // it is. Somebody who pressed "Lock" must still be locked out.
  try {
    localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  rememberProfile(null);
  window.location.reload();
}

export async function changeOwnPassword(newPassword: string): Promise<string | null> {
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  return error ? error.message : null;
}

// ---------------------------------------------------------------------------
// Provisioning (teacher only)
//
// Accounts are created in the Supabase dashboard, not from here, and the app
// links them afterwards. That is not a shortcut — the browser sign-up endpoint
// cannot do this job:
//
//   * It rejects any address whose domain has no MX records, so the synthetic
//     @students.fluence.local addresses are refused outright.
//   * It is rate limited to a couple of sign-ups an hour, so provisioning a
//     class through it would take most of a day.
//
// The dashboard uses the admin API, which is subject to neither. The admin API
// needs the service_role key, and that key must never reach a browser — so the
// account is made there, and the part that confers membership is done here.
// ---------------------------------------------------------------------------

const UUID_RULE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Links an account created in the dashboard to a student on the roster.
 *
 * The profile row *is* the membership: until it exists the account can sign in
 * and see exactly what a logged-out visitor sees.
 */
export async function linkStudentAccount(
  userId: string,
  username: string,
  studentId: string
): Promise<{ error: string | null }> {
  const id = userId.trim().toLowerCase();
  if (!UUID_RULE.test(id)) {
    return { error: "That does not look like a user UID. Copy it from Authentication → Users." };
  }

  const invalid = validateUsername(username);
  if (invalid) return { error: invalid };

  const { error } = await supabase.from("profiles").insert({
    id,
    username: normaliseUsername(username),
    student_id: studentId,
    role: "student",
  });

  if (!error) return { error: null };

  const m = error.message.toLowerCase();
  if (m.includes("profiles_username_key")) return { error: "That username is already taken." };
  if (m.includes("profiles_student_key")) return { error: "That student already has an account." };
  if (m.includes("profiles_pkey") || m.includes("duplicate key"))
    return { error: "That account is already linked." };
  if (m.includes("foreign key") || m.includes("violates foreign key"))
    return { error: "No account with that UID exists. Create it in the dashboard first." };

  return { error: error.message };
}

/** The roles a hire can be given from the app. */
export type StaffRole = "editor" | "teacher";

/**
 * Links a dashboard-created account to a member of staff.
 *
 * Never creates an `admin`. Making somebody head of the institution is a
 * deliberate act and belongs in the SQL editor, where it cannot be a mis-tap
 * in a dropdown. The database agrees: writing to profiles demands admin, so
 * this call fails outright for anyone else — which is what stops a hire
 * promoting themselves.
 */
export async function linkStaffAccount(
  userId: string,
  username: string,
  role: StaffRole
): Promise<{ error: string | null }> {
  const id = userId.trim().toLowerCase();
  if (!UUID_RULE.test(id)) {
    return { error: "That does not look like a user UID. Copy it from Authentication → Users." };
  }

  const invalid = validateUsername(username);
  if (invalid) return { error: invalid };

  const { error } = await supabase.from("profiles").insert({
    id,
    username: normaliseUsername(username),
    student_id: null,
    role,
  });

  if (!error) return { error: null };

  const m = error.message.toLowerCase();
  if (m.includes("profiles_username_key")) return { error: "That username is already taken." };
  if (m.includes("profiles_pkey") || m.includes("duplicate key"))
    return { error: "That account is already linked." };
  if (m.includes("foreign key"))
    return { error: "No account with that UID exists. Create it in the dashboard first." };
  if (m.includes("row-level security"))
    return { error: "Only the head of the institution can add staff." };

  return { error: error.message };
}

export interface StaffAccount {
  id: string;
  username: string;
  role: Role;
  createdAt: string;
}

export async function fetchStaffAccounts(): Promise<StaffAccount[]> {
  const { data, error } = await supabase
    .from("profiles")
    .select("id,username,role,created_at")
    .in("role", ["admin", "teacher"])
    .order("role")
    .order("username");

  if (error) return [];
  return (data ?? []).map((r) => ({
    id: r.id,
    username: r.username,
    role: r.role,
    createdAt: r.created_at,
  }));
}

export interface StudentAccount {
  id: string;
  username: string;
  studentId: string | null;
}

export async function fetchStudentAccounts(): Promise<StudentAccount[]> {
  const { data, error } = await supabase
    .from("profiles")
    .select("id,username,student_id")
    .eq("role", "student")
    .order("username");

  if (error) return [];
  return (data ?? []).map((r) => ({
    id: r.id,
    username: r.username,
    studentId: r.student_id,
  }));
}

/**
 * Removes the profile, which is what membership is. The auth account is left
 * behind — deleting it needs the service_role key, which must never reach the
 * browser — but without a profile it grants nothing and shows up nowhere.
 */
export async function revokeAccount(profileId: string): Promise<string | null> {
  const { error } = await supabase.from("profiles").delete().eq("id", profileId);
  return error ? error.message : null;
}

// ---------------------------------------------------------------------------
// Login throttling
//
// Client-side, so it is a speed bump rather than a wall — anyone who knows how
// can call the auth endpoint directly, where Supabase's own rate limiting is
// the thing that actually stops them. Its job is to make casual guessing at the
// teacher password from inside the app tedious enough to give up on.
// ---------------------------------------------------------------------------

const ATTEMPTS_KEY = "fluence_login_attempts";

interface Attempts {
  count: number;
  until: number;
}

const readAttempts = (): Attempts => {
  try {
    return JSON.parse(localStorage.getItem(ATTEMPTS_KEY) ?? '{"count":0,"until":0}');
  } catch {
    return { count: 0, until: 0 };
  }
};

const writeAttempts = (a: Attempts) => {
  try {
    localStorage.setItem(ATTEMPTS_KEY, JSON.stringify(a));
  } catch {
    /* ignore */
  }
};

/** Seconds still to wait, or 0. */
export const lockoutRemaining = (): number => {
  const { until } = readAttempts();
  return Math.max(0, Math.ceil((until - Date.now()) / 1000));
};

export const noteFailedLogin = (): number => {
  const a = readAttempts();
  const count = a.count + 1;
  // Free for the first three — a typo should not cost anything. After that it
  // doubles: 5s, 10s, 20s … capped at five minutes.
  const delay = count <= 3 ? 0 : Math.min(300, 5 * 2 ** (count - 4));
  writeAttempts({ count, until: Date.now() + delay * 1000 });
  return delay;
};

export const clearFailedLogins = () => writeAttempts({ count: 0, until: 0 });
