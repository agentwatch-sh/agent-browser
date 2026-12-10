// What the travel's files share: the log's name of an error and the fields of a record that a message carries.

/** C12, the log: an error's name can be set to any text, so only a plain name goes in a line. */
export const errorName = (e: unknown): string => { try { const n = (e as Error)?.name; return typeof n === "string" && /^[A-Za-z]{1,64}$/.test(n) ? n : "Error"; } catch { return "Error"; } };

export const pick = (o: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> => Object.fromEntries(fields.filter((f) => Object.hasOwn(o, f)).map((f) => [f, o[f]]));
