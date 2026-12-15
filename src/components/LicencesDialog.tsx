import { useEffect, useMemo, useState } from "react";
import { thirdPartyNotices } from "../api";
import { openInBrowser } from "../lib/weblinks";
import { parseNotices, searchNotices, type NoticePackage } from "../lib/notices";
import { Dialog } from "./Dialog";
import { ExternalLinkIcon, SearchIcon } from "./Icons";
import { Button } from "./ui/Button";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

/** ForgeGIT's own entry, first in the list. */
const OWN = "forgegit";

/**
 * The licences of everything ForgeGIT is made with, laid out like Settings: the packages
 * on the left (with a search), the chosen one's licence on the right. ForgeGIT's own
 * licence comes first.
 */
export function LicencesDialog({ onClose }: { onClose: () => void }) {
  const [packages, setPackages] = useState<NoticePackage[] | null>(null);
  const [own, setOwn] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState(OWN);

  useEffect(() => {
    let live = true;
    thirdPartyNotices()
      .then((found) => {
        if (!live) return;
        setPackages(parseNotices(found.notices));
        setOwn(found.license);
      })
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, []);

  const shown = useMemo(() => searchNotices(packages ?? [], query), [packages, query]);
  const selected = chosen === OWN ? null : (packages?.find((entry) => key(entry) === chosen) ?? null);

  return (
    <Dialog
      title={t("licencesDialog.thirdPartyLicences")}
      className="settings-window licences-window"
      closable
      error={error}
      onCancel={onClose}
      buttons={
        <Button kind="secondary" onClick={onClose} autoFocus>
          {t("common.done")}
        </Button>
      }
    >
      <div className="settings">
        <nav className="settings-nav licences-nav" aria-label={t("licencesDialog.packages")}>
          <label className="licences-search">
            <SearchIcon size={13} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("licencesDialog.searchPackagesOrLicences")} aria-label={t("licencesDialog.searchPackagesOrLicences")} spellCheck={false} />
          </label>
          {!query && (
            <button className={`settings-tab${chosen === OWN ? " selected" : ""}`} onClick={() => setChosen(OWN)}>
              <span className="settings-tab-text">
                <span>ForgeGIT</span>
                <span className="settings-tab-subtitle">{t("licencesDialog.mitLicense")}</span>
              </span>
            </button>
          )}
          {packages === null && !error && <p className="licences-empty">{t("licencesDialog.readingTheLicences")}</p>}
          {packages !== null && shown.length === 0 && <p className="licences-empty">{t("licencesDialog.noPackageMatchesQuery", { query })}</p>}
          {shown.map((entry) => (
            <button key={key(entry)} className={`settings-tab${chosen === key(entry) ? " selected" : ""}`} onClick={() => setChosen(key(entry))} title={`${entry.name} ${entry.version}`}>
              <span className="settings-tab-text">
                <span className="licences-name">{entry.name}</span>
                <span className="settings-tab-subtitle">
                  {entry.version} · {entry.license}
                </span>
              </span>
            </button>
          ))}
        </nav>
        <section className="settings-panel licences-panel">
          {selected ? (
            <>
              <h3>
                {selected.name}
                <span className="settings-panel-subtitle">
                  {t("licencesDialog.versionVersionLicense", { version: selected.version, license: selected.license })}
                </span>
              </h3>
              <Button kind="link" className="licences-home" onClick={() => openInBrowser(selected.home)} data-url={selected.home}>
                <ExternalLinkIcon size={12} />
                <span>{selected.home.replace(/^https?:\/\//, "")}</span>
              </Button>
              {selected.texts.length === 0 ? (
                <p className="licences-note">{t("licencesDialog.thisPackageDoesntComeWithA", { license: selected.license })}</p>
              ) : (
                selected.texts.map((text, index) => (
                  <pre key={index} className="licences-text">
                    {text}
                  </pre>
                ))
              )}
            </>
          ) : (
            <>
              <h3>
                {tx("licencesDialog.forgeGitPart", { part: <span className="settings-panel-subtitle">{t("licencesDialog.mitLicense")}</span> })}
              </h3>
              <p className="licences-note">
                {t("licencesDialog.forgeGitIsFreeAndOpenSource", { value: packages && t("licencesDialog.itsMadeWithPackagecountOpenSource", { packageCount: packages.length }) })}
              </p>
              {own ? <pre className="licences-text">{own}</pre> : <p className="licences-note">{t("licencesDialog.theLicenceTextWasntInstalledWith")}</p>}
            </>
          )}
        </section>
      </div>
    </Dialog>
  );
}

const key = (entry: NoticePackage) => `${entry.name}@${entry.version}`;
