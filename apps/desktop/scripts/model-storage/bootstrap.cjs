const { app } = require("electron");
const path = require("node:path");
app.disableHardwareAcceleration();
app.setPath("userData", process.argv[3]);
const timeout = setTimeout(() => {
  console.error("模型目录实测超时");
  app.exit(1);
}, 20 * 60_000);
app
  .whenReady()
  .then(() =>
    require(path.join(path.dirname(process.argv[4]), "runner.cjs")).run(
      process.argv[2],
      process.argv[3],
      process.argv[4]
    )
  )
  .then(() => {
    clearTimeout(timeout);
    app.exit(0);
  })
  .catch(error => {
    console.error(error);
    app.exit(1);
  });
