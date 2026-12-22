const port = process.env.PORT ?? "8080";
const dataDir = process.env.DATA_DIR ?? "./.dev-data";

console.log(`[dev] Starting @dev-platform/server on :${port} (dataDir=${dataDir})`);
const proc = Bun.spawn(["bun", "--watch", "apps/server/src/index.ts", "--port", port, "--data-dir", dataDir], {
  stdout: "inherit",
  stderr: "inherit",
  stdin: "inherit",
});

process.on("SIGINT", () => {
  proc.kill();
  process.exit(0);
});

await proc.exited;
