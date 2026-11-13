import { createApp } from "../server.mjs";
const app = createApp();
app.store.register(
  {
    role: "admin",
    email: "central@example.test",
    name: "Central piloto",
    password: "fixture-password-123",
  },
  true,
);
console.log((await app.listen()).port);
process.on("SIGTERM", async () => {
  await app.close();
  process.exit();
});
