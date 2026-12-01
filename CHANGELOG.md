# @runnerty/executor-shell changelog

## 3.2.1

### Bug fixes

- **Killing a process stops the command.** When a process was killed (from the API) or reached its `timeout`, Runnerty marked it as finished but the command kept running:

  - the pid was only stored once the command wrote to stdout, so a silent command was never killed;
  - the list of processes was parsed with `ps -o comm,...`, whose layout depends on the command names, so the local command was never found.

  The pid is now stored when the command starts, and the command and all its child processes are killed.

- **`timeout.action: "error"` ends the process with error.** The action was ignored and the process ended as successful. The configured retries apply.
- **A retry after a kill ends.** The killed flag was shared by every execution of the executor, so the retry never finished.
- **An invalid JSON output (`outputJSON`) ended the process twice.**

### Maintenance

- Tests (`npm test`). Only `index.js`, `schema.json` and `scaffold/` are published.
