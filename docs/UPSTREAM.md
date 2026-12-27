# Where the code came from
Ours to maintain from 27 Dec 2026. Licence headers stay in every file.

| Part | Source | Commit | Licence |
|---|---|---|---|
| ZIRO (the root tree) | https://github.com/ZiroEDA/ziro-designer | b973edb75927d5352fde3c4b574c5815a11ec34d | GPL-3.0-or-later |
| kweb (base of `klayout/`) | https://github.com/gdsfactory/kweb | b4c1e2c0dcb613aebd374931d247c302d88465af | MIT, (c) 2023 gdsfactory |
| rocket-engine (`engine/`, except `engine/bridge/`) | Team-RocketEDA/rocket-engine | 21fdb52 | MIT, see below |

Commit 21fdb52 carries no licence file. `engine/LICENSE` is the MIT licence that rocket-engine added later, in commit d43deee.
A few docs and tests of the copy had home folder paths removed in one commit after the unmodified import.
