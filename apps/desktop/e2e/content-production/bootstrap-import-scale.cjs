const { app } = require("electron");

// Stress the real renderer's parser and import state under an explicit V8 heap cap.
app.commandLine.appendSwitch("js-flags", "--max-old-space-size=512 --max-semi-space-size=16");
require("./bootstrap.cjs");
