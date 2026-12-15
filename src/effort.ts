export function mappedEffort(
  choice: string,
  mapping: Record<string, string>,
  supported: readonly string[],
  model = "the selected model",
): string {
  if (!Object.hasOwn(mapping, choice))
    throw new Error("Missing effort mapping");
  const native = mapping[choice];
  if (native === "max" || !supported.includes(native))
    throw new Error(
      `Configured effort mapping ${choice} → ${native} is unsupported by ${model}`,
    );
  return native;
}
