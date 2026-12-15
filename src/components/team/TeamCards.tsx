// Team activity as cards: the period's commits up top with a graph of each day, a card for
// each person with their own graph in their colour, and a card for each branch.
import { relativeTime } from "../../lib/format";
import { baseName } from "../../lib/paths";
import { change, dayLabel, labelledDays, perDay, previousPerDay, rhythm, withoutRemote } from "../../lib/team";
import { Avatar } from "../Avatar";
import { BranchIcon, LockIcon } from "../Icons";
import { AreaTrend } from "./AreaTrend";
import { DayTip, Divergence, Overlap, RingedAvatar, YouTag, type TeamData } from "./parts";
import { HotspotsCard, KindBar, KindsCard, LinesCard, PunchCard, RequestsCard } from "./TeamStats";
import { Chip } from "../ui/Chip";
import { locale, t } from "../../i18n";
import { tx } from "../../i18n/rich";

export function TeamCards({ team, work, requests, days, now, colorOf, isYou, yoursOn, lockOwners, tip, onShowBranch, onShowPerson }: TeamData) {
  const today = days[days.length - 1];
  const people = team.people.map((person) => ({ person, color: colorOf(person.email), daily: perDay(person.times, days) }));
  const totals = days.map((_, index) => people.reduce((sum, entry) => sum + entry.daily[index], 0));
  const total = team.people.reduce((sum, person) => sum + person.commits, 0);
  const busiestDay = totals.reduce((best, count, index) => (count > totals[best] ? index : best), 0);
  // Everyone's graph has the same scale, so they compare.
  const busiestPerson = Math.max(1, ...people.flatMap((entry) => entry.daily));
  const scale = Math.max(1, ...team.branches.flatMap((branch) => [branch.ahead, branch.behind]));
  const labelled = labelledDays(days.length);
  const at = (index: number) => `${(index / Math.max(1, days.length - 1)) * 100}%`;
  // The period before, as long, to compare with.
  const before = previousPerDay(team.previous, days);
  const changed = change(total, team.previous.length);
  const allTimes = team.people.flatMap((person) => person.times);
  const nameOf = (email: string) => team.people.find((person) => person.email.toLowerCase() === email)?.name ?? email;
  const workOf = (email: string) => work?.people.find((entry) => entry.email === email.toLowerCase());

  return (
    <div className="team-cards">
      <section className="team-hero">
        <div className="team-hero-summary">
          <div className="team-hero-figure">
            <span className="team-hero-number">{total.toLocaleString(locale())}</span>
            <span className="team-hero-text">
              <span>
                {tx("teamCards.commitsInTheLastDays", { count: total, days: team.days, value: changed !== null && (
                  <span className={`team-change ${changed > 0 ? "up" : changed < 0 ? "down" : ""}`} title={t("teamCards.commitsInTheDaysDaysBefore", { commits: t("count.commit", { count: team.previous.length }), days: team.days })}>
                    {t("teamCards.valueAbsVsTheDaysDays", { value: changed > 0 ? "+" : changed < 0 ? "−" : "", abs: Math.abs(changed), days: team.days })}
                  </span>
                ) })}
              </span>
              <span className="muted">
                {tx("teamCards.maincommitsOnMainValue", { mainCommits: team.mainCommits.toLocaleString(locale()), main: <span className="mono">{team.main}</span>, value: team.branches.length > 0 && t("teamCards.countOnBranches", { count: (total - team.mainCommits).toLocaleString(locale()), branches: t("count.branch", { count: team.branches.length }) }) })}
              </span>
            </span>
          </div>
          <div className="team-hero-people">
            {people.slice(0, 8).map(({ person, color }) => (
              <RingedAvatar key={person.email} person={person} color={color} size={30} />
            ))}
            {people.length > 8 && <span className="team-hero-more">+{people.length - 8}</span>}
          </div>
        </div>
        <div className="team-hero-chart">
          <div className="team-hero-chart-head">
            <span>{t("teamCards.commitsPerDay")}</span>
            {totals[busiestDay] > 0 && (
              <span className="muted">
                {t("teamCards.busiestDaylabelCommits", { dayLabel: dayLabel(days[busiestDay], today), commits: t("count.commit", { count: totals[busiestDay] }) })}
              </span>
            )}
          </div>
          <AreaTrend
            values={totals}
            ghost={before}
            top={Math.max(1, ...totals, ...before)}
            color="var(--accent)"
            height={112}
            label={t("teamCards.commitsPerDayOverTheLast", { days: team.days })}
            tip={tip}
            describe={(index) => (
              <>
                <DayTip label={dayLabel(days[index], today)} entries={people.map((entry) => ({ ...entry, count: entry.daily[index] }))} />
                <span className="team-tip-row muted">
                  <span className="team-ghost-key" />
                  {tx("teamCards.thePeriodBeforeBefore", { before: <span className="team-tip-value">{before[index]}</span> })}
                </span>
              </>
            )}
          />
          <div className="team-area-axis" aria-hidden="true">
            {days.map((day, index) =>
              labelled(index) ? (
                <span key={day} className={day === today ? "today" : undefined} style={{ left: at(index) }}>
                  {dayLabel(day, today)}
                </span>
              ) : null,
            )}
          </div>
        </div>
      </section>

      {(work || (requests && requests.length > 0)) && (
        <div className="team-panels">
          {work && work.kinds.length > 0 && <KindsCard work={work} tip={tip} />}
          {work && <LinesCard work={work} days={days} today={today} tip={tip} />}
          {work && work.hotspots.length > 0 && <HotspotsCard work={work} nameOf={nameOf} colorOf={colorOf} tip={tip} />}
          <PunchCard times={allTimes} tip={tip} />
          {requests && requests.length > 0 && <RequestsCard requests={requests} since={team.since} />}
        </div>
      )}

      <h3 className="team-section-title">{t("teamCards.people")}</h3>
      <ul className="team-card-grid">
        {people.map(({ person, color, daily }) => (
          <li key={person.email}>
            <button className="team-person-card" onClick={() => onShowPerson(person)} title={t("teamCards.highlightPersonnameSCommits", { personName: person.name })}>
              <span className="team-person-card-head">
                <RingedAvatar person={person} color={color} size={36} />
                <span className="team-person-card-name">
                  <span>
                    {person.name}
                    {isYou(person.email) && <YouTag />}
                  </span>
                  <span className="muted">{t("teamCards.lastTime", { time: relativeTime(person.latest, now / 1000) })}</span>
                </span>
                <span className="team-person-card-count">
                  {person.commits.toLocaleString(locale())}
                  <span className="muted">{t("teamCards.commits", { count: person.commits })}</span>
                </span>
              </span>
              <AreaTrend
                values={daily}
                top={busiestPerson}
                color={color}
                height={52}
                label={t("teamCards.personnameSCommitsPerDay", { personName: person.name })}
                tip={tip}
                describe={(index) => <strong>{`${dayLabel(days[index], today)} · ${t("count.commit", { count: daily[index] })}`}</strong>}
              />
              <span className="team-rhythm">
                <span>
                  {tx("teamCards.activeOnActiveDays", { count: rhythm(daily).active, active: <strong>{rhythm(daily).active}</strong> })}
                </span>
                <span>
                  {tx("teamCards.streakInARowAtMost", { streak: <strong>{rhythm(daily).streak}</strong> })}
                </span>
                {workOf(person.email) && (workOf(person.email)?.added ?? 0) + (workOf(person.email)?.removed ?? 0) > 0 && (
                  <span>
                    <span className="added">+{workOf(person.email)?.added.toLocaleString(locale())}</span> <span className="removed">−{workOf(person.email)?.removed.toLocaleString(locale())}</span>
                  </span>
                )}
              </span>
              {workOf(person.email) && <KindBar kinds={workOf(person.email)?.kinds ?? []} tip={tip} />}
              <span className="team-chips">
                {person.branches.slice(0, 3).map((branch) => (
                  <Chip key={branch} className="team-branch-chip">
                    {withoutRemote(branch)}
                  </Chip>
                ))}
                {person.branches.length > 3 && <span className="muted">+{person.branches.length - 3}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>

      {team.branches.length > 0 && (
        <>
          <h3 className="team-section-title">{t("teamCards.branchesInProgress")}</h3>
          <ul className="team-card-grid">
            {team.branches.map((branch) => (
              <li key={branch.name}>
                <button className="team-branch-card" onClick={() => onShowBranch(branch)} title={t("teamCards.highlightBranchnameSHistory", { branchName: branch.name })}>
                  <span className="team-branch-card-head">
                    <BranchIcon size={14} />
                    <span className="team-branch-card-name mono">{withoutRemote(branch.name)}</span>
                    <span className="muted">{relativeTime(branch.latest, now / 1000)}</span>
                  </span>
                  <Divergence branch={branch} main={team.main} scale={scale} labels />
                  <span className="team-branch-card-foot">
                    <span className="team-avatars">
                      {branch.people.slice(0, 4).map((person) => (
                        <Avatar key={person.email} name={person.name} email={person.email} size={20} color={colorOf(person.email)} />
                      ))}
                    </span>
                    <span className="muted">
                      {t("count.commit", { count: branch.times.length })} · {t("count.file", { count: branch.files })}
                    </span>
                    <Overlap files={yoursOn(branch)} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {lockOwners && lockOwners.length > 0 && (
        <>
          <h3 className="team-section-title">{t("common.lockedFiles")}</h3>
          <ul className="team-card-grid">
            {lockOwners.map(([owner, held]) => (
              <li key={owner} className="team-lock-card">
                <span className="team-lock-card-head">
                  <LockIcon size={14} />
                  {held[0].mine ? t("teamCards.ownerYou", { owner }) : owner}
                  <span className="muted">{t("count.file", { count: held.length })}</span>
                </span>
                <span className="team-lock-card-files mono" title={held.map((lock) => lock.path).join("\n")}>
                  {held
                    .slice(0, 5)
                    .map((lock) => baseName(lock.path))
                    .join("\n")}
                  {held.length > 5 && t("teamCards.andCountMore", { count: held.length - 5 })}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
