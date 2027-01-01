/** A running run's process group. `owner` is null where the group was not shown to be the task's. */
export type RunningGroup = {
  id: string;
  group: number;
  started: string;
  owner: string | null;
  declaredBytes: number;
};

/**
 * A task fact read at most once per task for one pass: the home answers each
 * from its task record, and a line holds several runs of most tasks.
 */
export function oncePerTask<T>(read: (taskId: string) => T): (taskId: string) => T {
  const known = new Map<string, T>();
  return (taskId) => {
    if (known.has(taskId)) return known.get(taskId) as T;
    const value = read(taskId);
    known.set(taskId, value);
    return value;
  };
}
