const roots = {
  "@legion/content": new URL("../content/src/index.ts", import.meta.url),
  "@legion/sim": new URL("../sim/src/index.ts", import.meta.url),
};

export async function resolve(specifier, context, nextResolve) {
  const root = roots[specifier];
  if (root) {
    return { url: root.href, shortCircuit: true };
  }
  if (specifier.endsWith(".js")) {
    try {
      return await nextResolve(`${specifier.slice(0, -3)}.ts`, context);
    } catch {
      return nextResolve(specifier, context);
    }
  }
  return nextResolve(specifier, context);
}
