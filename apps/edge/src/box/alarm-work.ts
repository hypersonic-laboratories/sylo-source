// The box's own work in the object's alarm, beside the turns (the commands spec, rule 226): its start or stop, the code host's look, the home's,
// and the jobs'. The first three go in turn and a failure in one skips those after it, as before. The look at the jobs comes after them and
// runs whatever became of them: a job that has ended keeps the box up and books its time until it is looked at, so its look cannot wait on a
// box that failed to start or a code host that is down. Each failure is reported.

export interface BoxAlarmSteps {
  /** The box's start or stop. */
  readonly box: () => Promise<unknown>;
  readonly codeHost: () => Promise<unknown>;
  readonly home: () => Promise<unknown>;
  /** The look at the jobs. */
  readonly jobs: () => Promise<unknown>;
  /** The object has handed over: nothing more runs. */
  readonly handing: () => boolean;
  readonly report: (error: unknown) => void;
}

export function boxAlarmWork(steps: BoxAlarmSteps): Promise<unknown> {
  if (steps.handing()) {
    return Promise.resolve();
  }
  const then = (step: () => Promise<unknown>) => () => (steps.handing() ? undefined : step());
  return steps.box().then(then(steps.codeHost)).then(then(steps.home)).catch(steps.report).then(then(steps.jobs)).catch(steps.report);
}
