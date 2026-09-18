/**
 * Ambient declaration for croner.
 * croner ships types at types/croner.d.ts but its package.json "exports"
 * doesn't include them. This mirrors croner's own types verbatim.
 */
declare module 'croner' {
  interface CronOptions {
    paused?: boolean;
    kill?: boolean;
    startAt?: string | Date;
    stopAt?: string | Date;
  }

  interface CronJob {
    stop(): void;
    pause(): void;
    resume(): void;
  }

  class Cron {
    constructor(pattern: string, fn: () => void | Promise<void>);
    constructor(pattern: string, options: CronOptions, fn: () => void | Promise<void>);
    next(prev?: Date): Date | undefined;
    previous(): Date | null;
    msToNext(): number;
    schedule(options: CronOptions, fn: () => void): CronJob;
  }

  export { Cron, type CronJob, type CronOptions };
}
