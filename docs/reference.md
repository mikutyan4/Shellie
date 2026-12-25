# Shellie reference

[Back to the quick start](../README.md#quick-start) · [SSH](../README.md#ssh) · [VS Code](../README.md#vs-code) · [MCP](../README.md#mcp)

## Choose a machine

A panel instance and the standalone CLI have different default storage locations. Check the hostname if two clients seem to see different files.

| How you start | Default hostname | Saved state | SSH endpoint |
| --- | --- | --- | --- |
| `npm run panel` → **Deploy instance** | `atlas-01` for the first instance | `.shellie/instances/atlas-01/` | Port shown under **Connect** |
| `npm run ssh` | `atlas` | `.shellie/` | `127.0.0.1:2222` |

In **Instances**, **Stop** closes the SSH and SFTP sessions. **Start** reopens the saved machine. The panel tries to resume running instances on their saved ports after a restart. If another process has claimed the port, free it and try again. A separately launched MCP process can keep accessing the database while SSH is stopped.

**Duplicate** copies the configuration into a new form. Deploying it creates a fresh filesystem and credentials. Templates and workspace preferences live in the browser.

### GPU presets

The [catalog](../src/gpus.js) contains 12 models. Search by name, memory, family, or workload, then compare presets. Vera Rubin pairs the Rubin GPU with a simulated Arm Vera CPU and a CUDA 13.4 preview stack. The B100 is a separate experimental Blackwell preset with an illustrative 192 GB memory setting.

The prices, driver versions, framework builds, resource utilization, and disk layout are simulation settings. For the underlying hardware references, see NVIDIA's [Vera Rubin](https://docs.nvidia.com/reference-architectures/vera-rubin-nvl72-ai-factory/system-hardware), [HGX comparison](https://docs.nvidia.com/reference-architectures/hgx-ai-factory/components), [L40S](https://www.nvidia.com/en-us/data-center/l40s/), [L4](https://www.nvidia.com/en-us/data-center/l4/), [RTX PRO 6000](https://www.nvidia.com/en-us/products/workstations/professional-desktop-gpus/rtx-pro-6000/), and [RTX 5090](https://www.nvidia.com/en-us/geforce/graphics-cards/50-series/rtx-5090/) pages. [Panel artwork and credits](../panel/assets/README.md)

## Standalone CLI

To try a built-in command with no model or web panel, install the dependencies and run this in the checkout. It initializes the [default profile](../profiles/h100.json) with eight simulated H100s.

```sh
node src/cli.js run 'hostname && nvidia-smi -L | wc -l'
```

Expect `"stdout": "atlas\n8\n"` in the JSON result. The CLI reuses the named session `default` across calls.

```sh
node src/cli.js run 'mkdir -p runs && cd runs && echo hello > note.md'
node src/cli.js run 'pwd; cat note.md'
npm run inspect
```

`inspect` reads the saved profile, revision, virtual files, machine facts, and named sessions. It never invokes the model.

### Standalone SSH and MCP

For model-backed commands, start `npm run model` in one host terminal if there is no model running. In a second terminal, run `npm run ssh`. In a third, use the generated key configuration.

```sh
ssh -F .shellie/ssh_config shellie 'nvidia-smi --query-gpu=index,name,memory.total --format=csv,noheader'
ssh -F .shellie/ssh_config shellie
```

Type `exit` or press **Ctrl+D** to end a login. Use `sftp -F .shellie/ssh_config shellie` for file transfers. To stop the servers, press **Ctrl+C** in their host terminals.

For a panel instance, the equivalent local key-based login is `ssh -F .shellie/instances/atlas-01/ssh_config shellie`. Both generated configurations pin the host key and disable use of the local SSH agent.

To point an MCP client at the **standalone** default machine, register a stdio server that launches Node directly. Replace the absolute path below.

```json
{
  "mcpServers": {
    "shellie": {
      "command": "node",
      "args": ["/absolute/path/to/Shellie/src/cli.js", "mcp"]
    }
  }
}
```

For a custom profile, pass the same `SHELLIE_DATA` and `SHELLIE_PROFILE` in every client's environment. For a panel instance, use the [generated MCP configuration](../README.md#mcp).

The `terminal` tool accepts a required `command` and an optional `session` (default `default`). A command failure returns a normal tool result with a nonzero `exitCode`. A simulator failure produces an MCP tool error. Each SSH login gets a fresh working directory and environment. Named CLI and MCP sessions remember their directories, variables, and exit codes.

### Custom profiles

Copy the profile and edit it before the first run. Shellie checks that the profile matches the saved machine on each subsequent start. Choose a fresh data directory to change hardware or users.

```sh
cp profiles/h100.json profiles/my-machine.json
# Edit profiles/my-machine.json, then set these in each host shell.
export SHELLIE_PROFILE="$PWD/profiles/my-machine.json"
export SHELLIE_DATA="$PWD/.shellie/my-machine"
npm run ssh
```

## Model options

The panel and `npm run demo` check **GET /health** on the local model port before starting the CPU launcher. The launcher reads `SHELLIE_LLAMA_SERVER` and `SHELLIE_GGUF` from [the local .env file](../.env.example). It runs llama.cpp offline with GPU offload disabled. `npm run model` starts the launcher explicitly.

To reuse an existing server, run it on `127.0.0.1` with a successful `GET /health` response and support for `POST /v1/chat/completions` with JSON Schema output. Set the model name and port in the host environment before starting Shellie. This example uses a model named `local-instruct` on port `8080`.

```sh
SHELLIE_MODEL_PORT=8080 SHELLIE_MODEL=local-instruct npm run panel
```

For an MCP client that supports **sampling**, add `"SHELLIE_AGENT": "sampling"` to the server entry's `env` object. The client supplies inference for those MCP calls. This can send the machine snapshot, including file contents, to the client's model provider. SSH and the CLI still use the local server for commands that require inference.

### Environment variables

Export these in the host shell or the MCP server configuration. Set the same data root for the panel and its mount helper. For a single process accessing a panel instance directly, set `SHELLIE_DATA` to that instance's subdirectory.

| Variable | Default | Purpose |
| --- | --- | --- |
| `SHELLIE_PANEL_PORT` | `4173` | Local web panel |
| `SHELLIE_SSH_PORT` | `2222` | Standalone SSH and SFTP |
| `SHELLIE_PROFILE` | `profiles/h100.json` | Profile for the CLI, standalone SSH, or MCP |
| `SHELLIE_DATA` | `.shellie` in this checkout | Data root for the panel or machine directory for the CLI |
| `SHELLIE_MODEL_PORT` | `18473` | Loopback model server |
| `SHELLIE_MODEL` | `shellie-local` | Model ID requested by the local agent |
| `SHELLIE_AGENT` | `local` | Use `sampling` for client-supplied MCP inference |

## Network access and SFTP

SSH and SFTP listen on loopback by default. To connect from another computer, choose **Instances → Connect → Network access**, select a private address on the host, and click **Apply**. Check the host fingerprint and share the generated password only through a private channel. Shellie leaves routing and firewall rules alone.

**This computer only** closes existing LAN sessions. Stopping the instance or restarting the panel also resets LAN access. Keep the web panel on a trusted single-user host. Anyone who can access it can see instance passwords and control the simulated machines.

For IDEs with SFTP support, use the host, port, username, and remote home directory under **Connect → VS Code & SFTP**. Use a separate SSH terminal for commands. For a manual SSHFS mount on another Linux computer, set these three variables to the values shown by the panel. The example values below point at the screenshot instance on the same host.

```sh
host=127.0.0.1
port=45433
user=researcher
mkdir -p "$HOME/Shellie-atlas"
sshfs -p "$port" "$user@$host:/home/$user" "$HOME/Shellie-atlas" \
  -o direct_io,dir_cache=no,attr_timeout=0,entry_timeout=0,negative_timeout=0,sshfs_sync,noexec,nosuid,nodev
ssh -p "$port" "$user@$host"
```

Use an empty mount directory. After closing the editor and terminal, run `fusermount3 -u "$HOME/Shellie-atlas"`. The [Linux workspace helper](../README.md#vs-code) checks for a local `.shellie/tools/sshfs` before searching the host's `PATH`.

SFTP supports small UTF-8 text files, directories, offsets, appends, metadata, and replacement by rename. Writes are limited to the guest home and guest `/tmp`. Uploads become visible to other clients when closed. If another client edited the same file in the meantime, reload it and reconcile the changes before saving again. File modes are simulated. Binary files, symlinks, and native remote debugging are unsupported.

## Terminal and Vim

Shellie handles common commands such as `pwd`, `whoami`, `cd`, `ls -la`, `mkdir -p`, `touch`, `echo`, `printf`, `cat`, `head`, `tail`, `wc`, `nproc`, `free -h`, and idle `nvidia-smi` without inference. Supported pipes, literal redirections, `;`, and `&&` work together. An unsupported stage sends the whole command to the model.

- **Tab** completes commands and paths. Press it twice to list ambiguous matches. For `cd` and `rmdir`, suggestions are directories.
- **Backspace** and **Ctrl+H** erase a character. **Ctrl+W** erases a word. **Ctrl+C** clears input or interrupts a command and sets `$?` to 130.
- An unknown bare command returns 127. The simulator checks its built-in list, profile software, remembered installations, and virtual `PATH`.
- `echo hello | tr a-z A-Z` translates simple ASCII ranges. `rmdir name` removes an empty directory. `rm -r name` removes its entire virtual subtree.

In an interactive SSH session, run `vim notes.md`, press **i**, type a line, press **Esc**, then type `:wq` and press **Enter**. Check the result with `cat notes.md`. The built-in editor requires an SSH PTY and accepts one simple filename without spaces. It uses no model tokens and checks for conflicting saves. Vim plugins, configuration files, and shell escapes are unsupported.

| Keys | Action |
| --- | --- |
| `i`, `I`, `a`, `A`, `o`, `O` | Insert, append, or open a line |
| Arrow keys, `h j k l`, `0`, `$`, `gg`, `G` | Move around the file |
| `Esc`, `x`, `dd`, `u` | Return to normal mode, delete a character or line, undo |
| `:w`, `:w filename`, `:wq`, `:x`, `:q`, `:q!` | Save, save as, save and exit, quit, or discard changes |

## Simulate a training run

On a guest with at least two GPUs, run each command separately in a fresh virtual directory.

```sh
shellie-example train_lm.py
torchrun --standalone --nproc_per_node=2 train_lm.py --steps 3
torchrun --standalone --nproc_per_node=2 train_lm.py --steps 5 --resume
cat metrics.jsonl
cat checkpoint.json
```

The [bundled script](../examples/train_lm.py) describes a 1.42B-parameter decoder with synthetic batches. For this exact script and launch format, the model supplies simulated losses. Shellie computes token totals and saves the log and checkpoint together. `checkpoint.pt` contains metadata only. Starting without `--resume` replaces the previous outputs in that directory. See the [training test report](../reports/training-qa.md).

## Storage and security

- `machine.sqlite` holds the virtual filesystem, machine facts, and named session state. The simulator uses a snapshot instead of replaying chat history. A revision check prevents a stale model response from overwriting newer changes. Review the current state before retrying a conflicting command.
- The generated keys, login password, profile, and database live in each panel instance's directory. The owner-readable `login` file is outside the guest. Keep the entire `.shellie/` directory private. Open only the mounted workspace in your editor.
- The state limit is 16 KiB, including paths and metadata. A file holds up to 8,192 characters and a command up to 4,096 characters. A model turn has a 240-second deadline and can hit its context limit sooner.
- The model receives the command and current virtual snapshot. Shellie validates proposed edits before saving them. Guest paths are virtual. Treat saved files and model output as untrusted data. Never send credentials, and use simulated metrics only for demonstrations.
- Outside the built-in editor, SSH is line-oriented. Other full-screen apps, streaming processes, and real background jobs are unsupported. General model-generated commands can invent details or miss side effects.

## Tests and live demo

Run `npm test` to exercise the panel, command handling, interactive SSH, SFTP, and MCP stdio. The tests use controlled model replies and loopback connections. They require OpenSSH and no model download.

Run `npm run demo` to check the installed model. The demo starts a temporary machine, asks simulated PyTorch for a GPU count through MCP, writes a file, and reads it through a fresh OpenSSH login. It restarts the MCP client and checks the saved working directory, file contents, and GPU table.

Allow a few minutes for CPU inference. The final line should read `Passed · GPU count, filesystem, SSH and MCP restart`. The demo removes its temporary data and stops only the model it started.
