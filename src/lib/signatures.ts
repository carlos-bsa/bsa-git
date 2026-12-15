// Commit signatures, in words.
import type { CommitSignature } from "../api";
import { t } from "../i18n";

const KINDS: Record<CommitSignature["kind"], string> = { gpg: "GPG", ssh: "SSH", x509: "X.509" };

/** A signature's mark ("Verified"), how it looks, and what it means. */
export function describeSignature(signature: CommitSignature): { label: string; tone: "good" | "neutral" | "warning" | "bad"; detail: string } {
  const kind = KINDS[signature.kind];
  const by = signature.signer ? t("signatures.bySigner", { signer: signature.signer }) : "";
  const key = signature.key ? ` (${kind} key ${signature.key})` : ` (${kind})`;
  switch (signature.status) {
    case "good":
      return { label: t("signatures.verified"), tone: "good", detail: t("signatures.signedByKeyAndTheSignature", { by, key }) };
    case "untrusted":
      return { label: t("signatures.signed"), tone: "neutral", detail: t("signatures.aGoodSignatureByKeyBut", { by, key }) };
    case "expired":
      return { label: t("signatures.signedExpired"), tone: "warning", detail: t("signatures.aGoodSignatureByKeyBut2", { by, key }) };
    case "revoked":
      return { label: t("signatures.signedKeyRevoked"), tone: "bad", detail: t("signatures.signedByKeyWithAKey", { by, key }) };
    case "bad":
      return { label: t("signatures.badSignature"), tone: "bad", detail: t("signatures.theSignatureKeyDoesntMatchThe", { key }) };
    case "unchecked":
      return {
        label: t("signatures.signed"),
        tone: "neutral",
        detail:
          signature.kind === "ssh"
            ? t("signatures.signedWithAnSshKeyGit")
            : t("signatures.signedKeyButTheKeyIsnt", { key }),
      };
  }
}
