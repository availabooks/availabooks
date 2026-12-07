// Simmy host: mounts the Excel simulator (<simmy-app> from the Availabooks CDN) into
// chapter blocks. Source of tools/system-files/dev/simmy.js.
//
// A chapter imports it with `_$_import: simmy` and places
//
//     ::: {.simmy #ch02-practice src="https://simmy-modules.cotc.workers.dev/ch02-managing-workbooks/config.yaml"}
//     *The interactive Excel simulator appears here.*
//     :::
//
// Always mounts with platform=win (MO exams are Windows Excel). Optional
// attributes: mode (movie|kiosk), ribbon (open|collapsed), cdn (override the
// default simmy.js URL), fit-screen="true".
import { start } from "./mount.js"

start()
