// Settings versions the user has acknowledged for an external provider. Lives as long as the app.
const acknowledged = new Set<number>();

export const hasAiAck = (version: number): boolean => acknowledged.has(version);

export const addAiAck = (version: number): void => {
  acknowledged.add(version);
};

/** For tests */
export const resetAiAck = (): void => acknowledged.clear();
