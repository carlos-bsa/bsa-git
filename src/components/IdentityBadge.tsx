import { avatarColor } from "../lib/colors";
import type { Identity } from "../lib/identities";

/** An identity's round badge: the first letter of its name, in a colour of its own. */
export function IdentityBadge({ identity, size = 20 }: { identity: Pick<Identity, "id" | "label">; size?: number }) {
  const letter = identity.label.trim().charAt(0).toUpperCase() || "?";
  return (
    <span className="avatar identity-badge" style={{ width: size, height: size, background: avatarColor(identity.id), fontSize: Math.round(size * 0.48) }} aria-hidden="true">
      <span className="avatar-initials">{letter}</span>
    </span>
  );
}
