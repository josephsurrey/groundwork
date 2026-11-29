import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { data } from "./data";
import { GROUNDWORK_ROLES } from "./data/types";
import { EMAIL_PATTERN } from "./data/stub";
import { ROLE_LABELS } from "./roles";
import type {
  GroundworkAccounts,
  GroundworkRole,
  GroundworkSession,
  GroundworkUser,
} from "./data/types";

interface AccountsScreenProps {
  session: GroundworkSession;
  /** Injectable for tests; defaults to the app's data layer. */
  accounts?: GroundworkAccounts;
}

/**
 * Accounts screen (F-003): the property manager lists staff logins and
 * creates new ones. Any other role navigating directly gets an explicit
 * "Not authorized" message and the data layer is never called. §7.17:
 * accounts are disabled, never deleted.
 */
export default function AccountsScreen({
  session,
  accounts = data.accounts,
}: AccountsScreenProps) {
  if (session.user.role !== "property-manager") {
    return (
      <section data-testid="accounts-screen" aria-labelledby="accounts-heading">
        <h1 id="accounts-heading">Not authorized</h1>
        <p role="alert">
          Not authorized. Only the property manager can manage staff accounts.
        </p>
      </section>
    );
  }
  return <AccountsManager accounts={accounts} />;
}

/** Hooks live here so the unauthorized branch above stays hook-free. */
function AccountsManager({ accounts }: { accounts: GroundworkAccounts }) {
  const [rows, setRows] = useState<GroundworkUser[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<GroundworkRole>("gardening-team");
  const [password, setPassword] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    void accounts.listAccounts().then((result) => {
      if (!active) return;
      if (result.ok) {
        setRows(result.accounts);
        setListError(null);
      } else {
        setRows([]);
        setListError(result.message);
      }
    });
    return () => {
      active = false;
    };
  }, [accounts]);

  /** Mirrors the provider's validation so problems surface before submitting. */
  function validate(): string | null {
    if (!EMAIL_PATTERN.test(email.trim())) {
      return "Enter a valid email address";
    }
    if (displayName.trim().length === 0) {
      return "Enter a display name";
    }
    if (!GROUNDWORK_ROLES.includes(role)) {
      return "Choose a role";
    }
    if (password.length < 8) {
      return "Password must be at least 8 characters";
    }
    return null;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const problem = validate();
    if (problem !== null) {
      setFormError(problem);
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      const result = await accounts.createAccount({
        email: email.trim(),
        password,
        displayName: displayName.trim(),
        role,
      });
      if (!result.ok) {
        setFormError(result.message);
        return;
      }
      setEmail("");
      setDisplayName("");
      setPassword("");
      setRole("gardening-team");
      const listed = await accounts.listAccounts();
      if (listed.ok) {
        setRows(listed.accounts);
      } else {
        // The create succeeded but the refetch failed: still show the new
        // account's row so it is not silently invisible.
        setRows((current) =>
          current === null
            ? [result.account]
            : [...current, result.account].sort((a, b) =>
                a.email.localeCompare(b.email),
              ),
        );
      }
    } catch {
      setFormError("Could not create the account. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggle(account: GroundworkUser) {
    const result = await accounts.setAccountEnabled(
      account.email,
      !account.enabled,
    );
    if (result.ok) {
      setRows(
        (current) =>
          current === null
            ? null
            : current.map((row) =>
                row.email === result.account.email ? result.account : row,
              ),
      );
    } else {
      setListError(result.message);
    }
  }

  return (
    <section data-testid="accounts-screen" aria-labelledby="accounts-heading">
      <h1 id="accounts-heading">Accounts</h1>
      {listError === null ? null : (
        <p role="alert" data-testid="accounts-list-error">
          {listError}
        </p>
      )}
      <table data-testid="accounts-list">
        <thead>
          <tr>
            <th scope="col">Email</th>
            <th scope="col">Display name</th>
            <th scope="col">Role</th>
            <th scope="col">Status</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows === null ? (
            <tr>
              <td colSpan={5}>Loading…</td>
            </tr>
          ) : (
            rows.map((account) => (
              <tr key={account.email} data-testid="account-row">
                <td data-testid="account-email">{account.email}</td>
                <td>{account.displayName}</td>
                <td>{ROLE_LABELS[account.role]}</td>
                <td data-testid="account-enabled">
                  {account.enabled ? "Enabled" : "Disabled"}
                </td>
                <td>
                  <button
                    type="button"
                    data-testid="account-toggle"
                    onClick={() => void handleToggle(account)}
                  >
                    {account.enabled ? "Disable" : "Enable"}
                  </button>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>

      <h2 id="create-account-heading">Create staff account</h2>
      <form
        data-testid="create-account-form"
        aria-labelledby="create-account-heading"
        // Validation is app-rendered (assertable alert text, identical across
        // browsers) rather than native bubbles — hence noValidate.
        noValidate
        onSubmit={handleSubmit}
      >
        <label htmlFor="account-email">Email</label>
        <input
          id="account-email"
          name="email"
          type="email"
          autoComplete="off"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <label htmlFor="account-display-name">Display name</label>
        <input
          id="account-display-name"
          name="displayName"
          type="text"
          autoComplete="off"
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
        />
        <label htmlFor="account-role">Role</label>
        <select
          id="account-role"
          name="role"
          value={role}
          onChange={(event) => setRole(event.target.value as GroundworkRole)}
        >
          {GROUNDWORK_ROLES.map((option) => (
            <option key={option} value={option}>
              {ROLE_LABELS[option]}
            </option>
          ))}
        </select>
        <label htmlFor="account-password">Password</label>
        <input
          id="account-password"
          name="password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <button type="submit" disabled={submitting}>
          Create account
        </button>
      </form>
      {formError === null ? null : (
        <p role="alert" data-testid="accounts-form-error">
          {formError}
        </p>
      )}
    </section>
  );
}
