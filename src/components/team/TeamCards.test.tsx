import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { TeamActivity, TeamPerson } from "../../api";
import english from "../../i18n/locales/en.json";
import { applyMessages, ENGLISH } from "../../i18n";
import { TeamCards } from "./TeamCards";
import type { TeamData } from "./parts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 12, 12);
const DAYS = Array.from({ length: 7 }, (_, index) => Date.UTC(2026, 11, 6 + index));

function person(name: string, commits: number): TeamPerson {
  const times = Array.from({ length: commits }, (_, index) => Math.floor((NOW - (index + 1) * 3_600_000) / 1000));
  return { name, email: `${name.toLowerCase()}@example.com`, commits, latest: times[0] ?? 0, branches: ["main"], times };
}

function data(people: TeamPerson[], previous = 0): TeamData {
  const team: TeamActivity = {
    since: Math.floor((NOW - 7 * DAY) / 1000),
    days: 7,
    main: "origin/main",
    people,
    branches: [],
    mainCommits: people.reduce((sum, each) => sum + each.commits, 0),
    previous: Array.from({ length: previous }, (_, index) => Math.floor((NOW - 8 * DAY - index * 3_600_000) / 1000)),
  };
  return {
    team,
    work: null,
    requests: null,
    days: DAYS,
    now: NOW,
    colorOf: () => "#888888",
    isYou: () => false,
    yoursOn: () => [],
    lockOwners: null,
    tip: { show: () => {}, hide: () => {} },
    onShowBranch: () => {},
    onShowPerson: () => {},
  };
}

/** The words beside the period's big number (with the change from the period before), the number first. */
function hero(people: TeamPerson[], previous = 0): string {
  const html = renderToStaticMarkup(<TeamCards {...data(people, previous)} />);
  const number = /<span class="team-hero-number">([^<]*)<\/span>/.exec(html)?.[1] ?? "";
  const words = /<span class="team-hero-text"><span>([^<]*)/.exec(html)?.[1] ?? "";
  const change = /<span class="team-change[^"]*"[^>]*>([^<]*)<\/span>/.exec(html)?.[1] ?? "";
  return `${number} ${words}${change}`;
}

afterEach(() => applyMessages(ENGLISH, english));

describe("the team's period, up top", () => {
  it("says commit or commits to agree with the number shown big", () => {
    expect(hero([person("Rosa", 1)])).toBe("1 commit in the last 7 days");
    expect(hero([person("Rosa", 2)])).toBe("2 commits in the last 7 days");
    expect(hero([person("Rosa", 1), person("Ivan", 2)])).toBe("3 commits in the last 7 days");
  });

  it("keeps the change from the period before in the same phrase", () => {
    expect(hero([person("Rosa", 1)], 2)).toBe("1 commit in the last 7 days−50% vs the 7 days before");
    expect(hero([person("Rosa", 4)], 2)).toBe("4 commits in the last 7 days+100% vs the 7 days before");
  });

  it("picks the form of a language with more of them by the number, though the number isn't in the phrase", () => {
    // Made-up phrases that only say which form was picked.
    applyMessages("ru", {
      "teamCards.commitsInTheLastDays_one": "one, {days}{value}",
      "teamCards.commitsInTheLastDays_few": "few, {days}{value}",
      "teamCards.commitsInTheLastDays_many": "many, {days}{value}",
      "teamCards.commitsInTheLastDays_other": "other, {days}{value}",
    });
    expect(hero([person("Rosa", 1)])).toBe("1 one, 7");
    expect(hero([person("Rosa", 2)])).toBe("2 few, 7");
    expect(hero([person("Rosa", 5)])).toBe("5 many, 7");
    expect(hero([person("Rosa", 21)])).toBe("21 one, 7");
    expect(hero([person("Rosa", 11)])).toBe("11 many, 7");
  });
});
