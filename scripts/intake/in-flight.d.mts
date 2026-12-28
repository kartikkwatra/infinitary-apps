export type TaskAnswer = Record<string, unknown>;
export type InFlight = {
  items: number[];
  tasks: { key: string; title: string; items: number[] }[];
  news: { number: number; at: string }[];
  waiting: number[];
  unnamed: string[];
  reads: { file: string; command: string }[];
};
export function parseTaskAnswer(text: string, file?: string): TaskAnswer;
export function inFlightFrom(answers: Record<string, TaskAnswer>, options?: { newsSince?: string | null; waitingTasks?: boolean }): InFlight;
export function readTaskAnswers(dir: string): Record<string, TaskAnswer>;
