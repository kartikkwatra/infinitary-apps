import { relative } from "node:path";
import { normalizePath, type Plugin, type Rollup } from "vite";
import { COMPILED_PATH } from "./generate-messages.ts";

/** The compiled catalog's table of every message by name. */
const TABLE = "MESSAGES";

type Statement = {
  module: string;
  names: readonly string[];
  uses: ReadonlySet<string>;
  /** Runs at load whatever reads it. */
  runs: boolean;
};

/**
 * Refuses a build whose bundle keeps the compiled catalog's table of every
 * message by name (docs/i18n/bundles-without-the-table.md), naming the imports that
 * brought in the code that looks a message up by name. One such lookup, or a
 * call at load the bundler cannot prove idle, keeps every message, in every
 * language where the build takes the catalog as one module
 * (`inlineCatalogPlugin`), and each process that loads the bundle holds them
 * for nothing.
 *
 * The module graph alone cannot name the fault: nearly every module imports
 * the catalog for the messages it calls. So the refusal follows the names in
 * the code the bundler kept, from the table back to a statement no other
 * reads, and then the imports from the entry to that statement's module.
 *
 * `only` names one entry of a build whose other entries may hold the table.
 * Those share the catalog's file, so a single import that reaches the catalog
 * loads all of it, whatever it calls there: that refusal names the imports
 * alone.
 */
export function bundleCatalogFencePlugin(root: string, only?: string): Plugin {
  return {
    name: "bundle-catalog-fence",
    apply: "build",
    generateBundle(_options, bundle) {
      const chunks = only === undefined ? chunksOf(bundle) : chunksLoadedBy(this, bundle, only);
      const catalog = chunks
        .flatMap((chunk) => Object.entries(chunk.modules))
        .find(
          ([id, module]) => show(root, id) === COMPILED_PATH && module.renderedExports.includes(TABLE),
        );
      if (!catalog) return;
      const kept = new Set(chunks.flatMap((chunk) => Object.keys(chunk.modules)));
      if (only !== undefined) {
        const imports = importsTo(this, catalog[0], kept, entryOf(bundle, only)?.facadeModuleId);
        this.error(
          `${only} loads ${COMPILED_PATH} with its table of every message (${TABLE}); it came in through ${imports.map((id) => show(root, id)).join(" -> ")}. Import what ${only} needs from a file that reaches no message (docs/i18n/bundles-without-the-table.md).`,
        );
      }
      const statements = chunks.flatMap((chunk) =>
        Object.entries(chunk.modules).flatMap(([id, { code }]) =>
          code ? statementsOf(id, this.parse(code)) : [],
        ),
      );
      const reads = chainToTable(root, statements);
      const [first] = reads;
      const imports = first ? importsTo(this, first.module, kept).map((id) => show(root, id)) : [];
      const names = reads.map(({ names }) => names[0] ?? "code run at load");
      this.error(
        `${COMPILED_PATH} keeps its table of every message (${TABLE}) in this bundle; it came in through ${imports.join(" -> ")}, by ${names.join(" -> ")}. Call each message by its own function (docs/i18n/bundles-without-the-table.md).`,
      );
    },
  };
}

function chunksOf(bundle: Rollup.OutputBundle): Rollup.OutputChunk[] {
  return Object.values(bundle).filter((file) => file.type === "chunk");
}

function entryOf(bundle: Rollup.OutputBundle, name: string): Rollup.OutputChunk | undefined {
  return chunksOf(bundle).find((chunk) => chunk.isEntry && chunk.name === name);
}

/** The entry's own chunk and every chunk it may load, at its start or later. */
function chunksLoadedBy(
  context: Rollup.PluginContext,
  bundle: Rollup.OutputBundle,
  name: string,
): Rollup.OutputChunk[] {
  const entry = entryOf(bundle, name);
  if (!entry) context.error(`This build has no entry named ${name} to keep the catalog out of.`);
  const loaded = new Set([entry]);
  for (const chunk of loaded)
    for (const file of [...chunk.imports, ...chunk.dynamicImports]) {
      const next = bundle[file];
      if (next?.type === "chunk") loaded.add(next);
    }
  return [...loaded];
}

/**
 * The shortest way from a statement nothing else reads to the table, that
 * statement first. A name is matched as the bundler wrote it, which is one
 * name for one thing within a chunk; a local that shares it can at worst
 * have the refusal name another way in, never pass or refuse a build.
 */
function chainToTable(root: string, statements: readonly Statement[]): Statement[] {
  const table = statements.find(
    ({ module, names }) => show(root, module) === COMPILED_PATH && names.includes(TABLE),
  );
  if (!table) return [];
  const readers = (read: Statement) =>
    statements.filter((one) => one !== read && read.names.some((name) => one.uses.has(name)));
  const chains = [[table]];
  const seen = new Set([table]);
  for (const chain of chains) {
    const [read] = chain as [Statement];
    const next = readers(read);
    if (read.runs || next.length === 0) return chain;
    for (const one of next) {
      if (seen.has(one)) continue;
      seen.add(one);
      chains.push([one, ...chain]);
    }
  }
  return chains.at(-1) ?? [];
}

/**
 * The shortest imports from an entry, or from the one given, to `module`,
 * through modules whose code the bundle kept where it can.
 */
function importsTo(
  context: Rollup.PluginContext,
  module: string,
  kept: ReadonlySet<string>,
  from?: string | null,
): string[] {
  const shortest = (through: (id: string) => boolean): string[] | undefined => {
    const chains = [[module]];
    const seen = new Set([module]);
    for (const chain of chains) {
      const info = context.getModuleInfo(chain[0] as string);
      if (!info || (from ? info.id === from : info.isEntry)) return chain;
      for (const next of [...info.importers, ...info.dynamicImporters]) {
        if (seen.has(next) || !through(next)) continue;
        seen.add(next);
        chains.push([next, ...chain]);
      }
    }
    return undefined;
  };
  return shortest((id) => kept.has(id)) ?? shortest(() => true) ?? [module];
}

/** Each top-level statement of a module's kept code: the names it declares and the names it reads. */
function statementsOf(module: string, program: Rollup.ProgramNode): Statement[] {
  return program.body.flatMap((node): Statement[] => {
    if (node.type === "VariableDeclaration")
      return node.declarations.map((one) => ({
        module,
        names: [...identifiersIn(one.id)],
        uses: identifiersIn(one.init),
        runs: false,
      }));
    if (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration")
      return [
        { module, names: node.id ? [node.id.name] : [], uses: identifiersIn(node), runs: false },
      ];
    return [{ module, names: [], uses: identifiersIn(node), runs: true }];
  });
}

/** Every identifier under `node` but a property's own name, which reads nothing. */
function identifiersIn(node: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const one of node) identifiersIn(one, found);
    return found;
  }
  if (typeof node !== "object" || node === null) return found;
  const { type, name, computed } = node as { type?: string; name?: unknown; computed?: boolean };
  if (type === "Identifier" && typeof name === "string") return found.add(name);
  for (const [key, value] of Object.entries(node)) {
    if (!computed && ((type === "MemberExpression" && key === "property") || key === "key"))
      continue;
    identifiersIn(value, found);
  }
  return found;
}

function show(root: string, id: string): string {
  return normalizePath(relative(root, id.split("?")[0] ?? id));
}
