import { useEffect, useState } from "react";
import { setRequestTask, type RequestTask } from "../api";
import { t } from "../i18n";

/**
 * A pull request's tasks (Bitbucket's), as they are here: ticking one off shows at once, and
 * goes back if Bitbucket doesn't take it.
 */
export function useRequestTasks(repoPath: string, number: number, tasks: RequestTask[] | undefined) {
  const [shown, setShown] = useState<RequestTask[]>(tasks ?? []);
  const [busy, setBusy] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setShown(tasks ?? []);
    setError(null);
  }, [tasks]);
  const tick = async (task: RequestTask, done: boolean) => {
    setError(null);
    setBusy((all) => new Set(all).add(task.id));
    setShown((all) => all.map((each) => (each.id === task.id ? { ...each, done } : each)));
    try {
      const now = await setRequestTask(repoPath, number, task.id, done);
      setShown((all) => all.map((each) => (each.id === task.id ? now : each)));
    } catch (reason) {
      setShown((all) => all.map((each) => (each.id === task.id ? task : each)));
      setError(String(reason));
    } finally {
      setBusy((all) => {
        const left = new Set(all);
        left.delete(task.id);
        return left;
      });
    }
  };
  return { tasks: shown, busy, error, tick };
}

type RequestTasksState = ReturnType<typeof useRequestTasks>;

/** "2 of 6 done". */
const tasksDone = (tasks: RequestTask[]) => t("requestTasks.filtercountOfTaskcountDone", { filterCount: tasks.filter((task) => task.done).length, taskCount: tasks.length });

/**
 * A pull request's tasks, under its description, drawn as the description's own checklists are
 * (its `- [ ]` lines), with boxes you can tick. Nothing where a site has no tasks.
 */
export function TasksInDescription({ state, canTick }: { state: RequestTasksState; canTick: boolean }) {
  const { tasks, busy, error, tick } = state;
  if (tasks.length === 0) return null;
  return (
    <div className="markdown request-tasks-described" role="group" aria-label={t("requestTasks.tasks")}>
      <p className="request-tasks-described-head">
        <strong>{t("requestTasks.tasks")}</strong> <span className="muted">{tasksDone(tasks)}</span>
      </p>
      <ul>
        {tasks.map((task) => {
          const [first, ...rest] = task.text.split("\n");
          const more = rest.join("\n").trim();
          return (
            <li key={task.id} className="markdown-task">
              <button
                type="button"
                role="checkbox"
                aria-checked={task.done}
                aria-label={first}
                className={`markdown-box request-task-tick${task.done ? " checked" : ""}`}
                disabled={!canTick || busy.has(task.id)}
                onClick={() => void tick(task, !task.done)}
                title={canTick ? (task.done ? t("requestTasks.markItNotDone") : t("requestTasks.tickItOff")) : undefined}
              />
              <div className="markdown-item">
                <p>
                  {first}
                  {more && <span className="request-task-more"> {more}</span>}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
      {error && <p className="review-error">{error}</p>}
    </div>
  );
}
