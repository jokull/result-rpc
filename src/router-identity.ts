/** Router paths use a dot between segments, including on the wire. */
export const assertPathSegment = (key: string): void => {
  if (key.length === 0 || key.includes(".")) {
    throw new TypeError(
      `Invalid RPC path segment ${JSON.stringify(key)}. Use nested records for subpaths.`,
    );
  }
};

/** Preserve the declaration's identity when adding a handler to its manifest. */
export const implementedContract = Symbol("result-rpc.implementedContract");
