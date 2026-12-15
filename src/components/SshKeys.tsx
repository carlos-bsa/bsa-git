import { useEffect, useState } from "react";
import { checkSshKey, generateSshKey, sshKeys, type SshCheck, type SshKey } from "../api";
import { copyText } from "../lib/clipboard";
import { openInBrowser } from "../lib/weblinks";
import { CheckIcon, CopyIcon, ExternalLinkIcon, EyeIcon, EyeOffIcon, KeyIcon } from "./Icons";
import { Loader } from "./Loader";
import { Button } from "./ui/Button";
import { t } from "../i18n";

/** Where GitHub takes a new SSH key. */
const GITHUB_NEW_KEY = "https://github.com/settings/ssh/new";

/** A key, its public half hidden until asked for, and whether GitHub accepts it. */
function KeyCard({ sshKey, check, checking }: { sshKey: SshKey; check: SshCheck | null; checking: boolean }) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await copyText(sshKey.publicKey);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };
  return (
    <div className="ssh-key">
      <div className="ssh-key-head">
        <KeyIcon size={15} />
        <span className="ssh-key-name">{sshKey.name}</span>
        {checking ? (
          <span className="ssh-key-state">{t("sshKeys.checkingGithub")}</span>
        ) : check ? (
          check.accepted ? (
            <span className="ssh-key-state accepted" title={check.message}>
              <CheckIcon size={11} />
              <span className="chip-text">{t("sshKeys.githubKnowsItValue", { value: check.user ? t("sshKeys.asUser", { user: check.user }) : "" })}</span>
            </span>
          ) : (
            <span className="ssh-key-state" title={check.message}>
              <span className="chip-text">{t("sshKeys.notOnGithub")}</span>
            </span>
          )
        ) : null}
        <div className="ssh-key-actions">
          <Button kind="outline" onClick={() => void copy()} title={t("sshKeys.copyThePublicKeyToAdd")}>
            {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
            <span className="button-label">{copied ? t("common.copied") : t("sshKeys.copyPublicKey")}</span>
          </Button>
          <Button
            kind="icon"
            onClick={() => setShown(!shown)}
            aria-pressed={shown}
            title={shown ? t("sshKeys.hideThePublicKey") : t("sshKeys.showThePublicKeyTheHalf")}
            aria-label={shown ? t("sshKeys.hideThePublicKey") : t("sshKeys.showThePublicKey")}
          >
            {shown ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
          </Button>
        </div>
      </div>
      <div className="ssh-key-meta">
        {sshKey.kind}
        {sshKey.comment ? ` · ${sshKey.comment}` : ""}
      </div>
      <div className="ssh-key-fingerprint">{sshKey.fingerprint}</div>
      {shown && <div className="ssh-key-public">{sshKey.publicKey}</div>}
    </div>
  );
}

/**
 * The SSH keys git uses for remotes over SSH: a card for each, and with none yet, three
 * steps to make one, add it to GitHub and check it works. Only public keys are read.
 */
export function SshKeys() {
  const [keys, setKeys] = useState<SshKey[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checks, setChecks] = useState<Map<string, SshCheck>>(new Map());
  const [checking, setChecking] = useState(false);
  const [making, setMaking] = useState<"closed" | "open" | "busy">("closed");
  const [name, setName] = useState("id_ed25519");
  const [passphrase, setPassphrase] = useState("");
  const [made, setMade] = useState<SshKey | null>(null);

  const load = () =>
    sshKeys()
      .then((found) => {
        setKeys(found);
        if (found.some((key) => key.name === name)) setName("id_ed25519_forgegit");
      })
      .catch((e) => setError(String(e)));
  useEffect(() => {
    void load();
    // Once, when Settings shows the section.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Ask GitHub about every key. */
  const checkAll = async (list: SshKey[]) => {
    setChecking(true);
    const next = new Map<string, SshCheck>();
    for (const key of list) {
      try {
        next.set(key.path, await checkSshKey("github.com", key.path));
      } catch (e) {
        next.set(key.path, { host: "github.com", accepted: false, user: null, message: String(e) });
      }
    }
    setChecks(next);
    setChecking(false);
  };

  const make = async () => {
    setMaking("busy");
    setError(null);
    try {
      const key = await generateSshKey(name.trim(), "", passphrase);
      setMade(key);
      setMaking("closed");
      setPassphrase("");
      await load();
    } catch (e) {
      setError(String(e));
      setMaking("open");
    }
  };

  if (keys === null && !error) return <Loader size={48} title={t("sshKeys.readingYourSshKeys")} />;
  const none = keys !== null && keys.length === 0;
  const newKey = made ?? (none ? null : undefined);

  const form = (
    <div className="ssh-make">
      <label className="ssh-field">
        <span>{t("common.name")}</span>
        <input className="text-input mono" value={name} onChange={(event) => setName(event.target.value)} spellCheck={false} aria-label={t("sshKeys.theNewKeysName")} />
      </label>
      <label className="ssh-field">
        <span>{t("sshKeys.passphraseOptional")}</span>
        <input className="text-input" type="password" value={passphrase} onChange={(event) => setPassphrase(event.target.value)} aria-label={t("sshKeys.aPassphraseForTheNewKey")} />
      </label>
      <Button kind="primary" onClick={() => void make()} disabled={making === "busy" || !name.trim()}>
        <span className="button-label">{making === "busy" ? t("sshKeys.makingIt") : t("sshKeys.makeTheKey")}</span>
      </Button>
    </div>
  );

  return (
    <div className="ssh-keys">
      {error && <p className="ssh-error">{error}</p>}
      {none || made ? (
        // Three steps: make a key, add it to GitHub, check it works.
        <ol className="ssh-steps">
          <li className={made ? "done" : "now"}>
            <span className="ssh-step-number">{made ? <CheckIcon size={13} /> : "1"}</span>
            <div>
              <div className="ssh-step-title">{t("sshKeys.makeAKey")}</div>
              {made ? (
                <div className="ssh-key-meta">{t("sshKeys.madeMadenameInYourSshFolder", { madeName: made.name })}</div>
              ) : (
                <>
                  <div className="ssh-key-meta">{t("sshKeys.youHaventGotAnSshKey")}</div>
                  {form}
                </>
              )}
            </div>
          </li>
          <li className={made ? "now" : ""}>
            <span className="ssh-step-number">2</span>
            <div>
              <div className="ssh-step-title">{t("sshKeys.addItToGithub")}</div>
              <div className="ssh-key-meta">{t("sshKeys.githubNeedsTheKeysPublicHalf")}</div>
              {newKey && (
                <div className="ssh-step-actions">
                  <Button kind="outline" onClick={() => void copyText(newKey.publicKey)}>
                    <CopyIcon size={13} />
                    <span className="button-label">{t("sshKeys.copyPublicKey")}</span>
                  </Button>
                  <Button kind="outline" onClick={() => openInBrowser(GITHUB_NEW_KEY)}>
                    <ExternalLinkIcon size={13} />
                    <span className="button-label">{t("sshKeys.openGithubsSshKeysPage")}</span>
                  </Button>
                </div>
              )}
            </div>
          </li>
          <li>
            <span className="ssh-step-number">3</span>
            <div>
              <div className="ssh-step-title">{t("sshKeys.checkItWorks")}</div>
              <div className="ssh-key-meta">{t("sshKeys.connectsToGithubComAndSays")}</div>
              {newKey && (
                <div className="ssh-step-actions">
                  <Button kind="outline" onClick={() => void checkAll([newKey])} disabled={checking}>
                    <span className="button-label">{checking ? t("common.checking") : t("sshKeys.checkWithGithub")}</span>
                  </Button>
                  {checks.get(newKey.path) && (
                    <span className={`ssh-key-state${checks.get(newKey.path)!.accepted ? " accepted" : ""}`}>
                      <span className="chip-text">
                        {checks.get(newKey.path)!.accepted ? t("sshKeys.githubKnowsYouValue", { value: checks.get(newKey.path)!.user ? t("sshKeys.asUser", { user: checks.get(newKey.path)!.user }) : "" }) : t("sshKeys.notYetAddItOnGithub")}
                      </span>
                    </span>
                  )}
                </div>
              )}
            </div>
          </li>
        </ol>
      ) : null}
      {!none && keys && (
        <>
          {keys.map((key) => (
            <KeyCard key={key.path} sshKey={key} check={checks.get(key.path) ?? null} checking={checking} />
          ))}
          <div className="ssh-step-actions">
            <Button kind="outline" onClick={() => void checkAll(keys)} disabled={checking}>
              <span className="button-label">{checking ? t("common.checking") : t("sshKeys.checkWithGithub")}</span>
            </Button>
            {making === "closed" && (
              <Button kind="outline" onClick={() => setMaking("open")}>
                <span className="button-label">{t("sshKeys.makeANewKey")}</span>
              </Button>
            )}
          </div>
          {making !== "closed" && form}
        </>
      )}
    </div>
  );
}
