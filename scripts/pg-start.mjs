import EmbeddedPostgres from "embedded-postgres";

const pg = new EmbeddedPostgres({
  databaseDir: "/tmp/pgdata-ci",
  user: "riskguard",
  password: "riskguard_dev_password",
  port: 5433,
  persistent: true,
});

await pg.initialise();
await pg.start();
await pg.createDatabase("riskguard_test");
console.log("PG_READY");
// keep process alive
setInterval(() => {}, 10000);
