export const cancelled = Object.freeze({
  _tag: "control/cancelled" as const,
  data: Object.freeze({}),
});

export const isCancelled = (value: unknown): value is typeof cancelled =>
  value !== null &&
  typeof value === "object" &&
  "_tag" in value &&
  value._tag === "control/cancelled";
