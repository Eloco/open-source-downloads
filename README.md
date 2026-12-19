# Open Source Downloads

Public workflow repository for running private collection adapters and forwarding their output
directly to the corresponding public catalog repositories.

Collector code lives in the private `Eloco/open-source-collector` repository. This repository
does not keep collected snapshots or workflow artifacts. The ESP32 collector writes its
processed result directly to the `data` branch of `Eloco/esp32-playground`.

Runs and logs are visible to readers of this public repository. The workflow prints only a short
summary; detailed collector diagnostics stay in the runner workspace and are not uploaded.
