/**
 * Ambient shim for the two archived Phase 2 preservation scripts, which import
 * an old absolute pg-embed path. The scripts are not part of the app runtime;
 * this declaration only keeps `bun run typecheck` deterministic on Windows.
 */
declare module "/home/z/my-project/pg-embed/node_modules/postgres/src/index.js" {
  const postgres: (
    ...args: unknown[]
  ) => (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown[]>;
  export default postgres;
}
