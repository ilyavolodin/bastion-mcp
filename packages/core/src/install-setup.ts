/** Whether an installation of a catalog entry waits for its owner before it can run (11.4), for every install path. */

type SetupForm = {
  variables?: readonly { required?: boolean; default?: unknown }[];
  secrets?: readonly unknown[];
};

/** True for a per-user account or key, a required variable without a default, or any secret to enter. */
export const installNeedsSetup = (spec: unknown, installForm: unknown): boolean => {
  const mode = (spec as { auth?: { mode?: string } } | null)?.auth?.mode;
  if (mode === 'userSecret' || mode === 'oauth') return true;
  const form = (installForm ?? {}) as SetupForm;
  return (
    (form.variables ?? []).some((v) => v.required === true && v.default === undefined) ||
    (form.secrets ?? []).length > 0
  );
};
