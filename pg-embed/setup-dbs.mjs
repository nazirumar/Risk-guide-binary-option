// Phase 2 sandbox setup — create verification databases on the local
// embedded Postgres, and clean the accidentally-polluted `postgres` DB.
import postgres from "postgres";

const sql = postgres("postgresql://postgres@127.0.0.1:5433/postgres", { onnotice: () => {} });

const exists = await sql`SELECT datname FROM pg_database WHERE datname IN ('riskguard','riskguard_test')`;
const names = exists.map((r) => r.datname);
if (!names.includes("riskguard")) await sql.unsafe("CREATE DATABASE riskguard");
if (!names.includes("riskguard_test")) await sql.unsafe("CREATE DATABASE riskguard_test");

// Clean the schema that was mistakenly pushed into the default `postgres` DB.
await sql.unsafe('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO postgres; GRANT ALL ON SCHEMA public TO public;');

const after = await sql`SELECT datname FROM pg_database WHERE datname IN ('riskguard','riskguard_test')`;
console.log("databases now:", after.map((r) => r.datname).sort().join(", "));
await sql.end();
