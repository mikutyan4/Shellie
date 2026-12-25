# Shellie

Shellie is a simulated Linux machine that an agent can use through MCP, or a person can visit with OpenSSH. Common commands use the virtual filesystem and hardware profile directly. For other commands an LLM generates stdout, stderr, an exit status and proposed edits to the virtual machine. Guest commands never go to a host shell. The SSH login banner and MCP results identify the simulation.

The included [machine profile](profiles/h100.json) gives `researcher@atlas` eight simulated H100s, 192 logical CPUs and 1 TiB of RAM. A training job can produce simulated logs and files. It cannot train a model or measure hardware performance.

## Quick start

Use Node.js 22.18+ and an OpenSSH client. From the project directory, install dependencies on a new checkout.

```sh
npm ci --ignore-scripts
```

Shellie uses a loopback model server. Set `SHELLIE_LLAMA_SERVER` and `SHELLIE_GGUF` in a local `.env` file as shown in [.env.example](.env.example). The first path points to the llama.cpp server executable and the second to an instruction-tuned GGUF model. A working configuration for this workspace is already in the ignored `.env`. The demo was tested with llama.cpp b9682 and Nemotron 3 Nano 4B Q4_K_M on CPU.

### Configure a server in the web console

```sh
npm run panel
```

Open [Shellie on localhost](http://127.0.0.1:4173). Keep the panel process running while you use your instances. The first deployment starts the local model if needed.

1. Select a GPU and quantity. Set CPU, memory, disk, Linux image, hostname and SSH user, or load a template.
2. Choose **Deploy instance**. The hourly rates are illustrative and no charges occur. Resource sizes describe simulated hardware. The virtual filesystem still has the demo limits below.
3. Under **Connect**, copy the SSH command (for example, `ssh -p 38929 researcher@127.0.0.1`). Verify the host fingerprint and use the generated **Instance password** when prompted. No local key file is required. Try `hostname; nproc; nvidia-smi --query-gpu=index,name --format=csv,noheader`. **Connect** also provides an MCP configuration that targets the same saved machine.
4. Use **Instances** to stop or resume SSH. A stopped instance keeps its data. **Duplicate** opens an editable copy of its configuration with a fresh filesystem on deployment. This preserves the original profile.

Each instance keeps a separate profile, database, generated password and SSH keys under `.shellie/instances/`. The password is stored in the owner-readable `login` file, outside the virtual filesystem. The local panel can display it on demand. Anyone with access to the local panel can control these simulated machines. Keep the panel on a trusted single-user host and never reuse passwords from real accounts. The old key-based SSH configuration still works for scripts.

The panel resumes running instances on their saved SSH ports. A port conflict produces an error instead of silently changing the address. Stopping SSH does not stop a separately launched MCP client. Use `SHELLIE_PANEL_PORT` to change the HTTP port. Saved templates and workspace preferences live in your browser.

### Connect from another computer

SSH starts on `127.0.0.1`. For another computer on the same trusted network, open **Instances → Connect → Network access**, select a private address on the host and click **Apply**. Copy the updated command. The same username, port and instance password work on both addresses. Share the password through a private channel. Network routing and firewall settings on your machines still apply.

Choosing **This computer only** closes LAN connections. Stopping the instance or restarting the panel also resets LAN access. The panel itself stays on loopback. Shellie does not change firewall rules.

### Open an instance in VS Code

**Instances → Connect → VS Code & SFTP** shows the SFTP command, virtual home folder and workspace command. SFTP shares the instance's SSH host, port and credentials. File operations never invoke the model.

On the Linux computer running Shellie, keep the panel and instance running. The workspace helper uses OpenSSH, [SSHFS](https://github.com/libfuse/sshfs), FUSE 3 and `findmnt`. Install the `sshfs` and `fuse3` packages if needed. This checkout also supports a local SSHFS executable in `.shellie/tools/sshfs`.

1. Run `npm run mount -- atlas-01` from the Shellie project, substituting your instance name. This mounts the virtual home and prints the path to a VS Code workspace. The helper uses the existing SSH configuration with the pinned host key.
2. In VS Code, choose **File → Open Workspace from File…** and select `.shellie/workspaces/atlas-01.code-workspace`. Only trust workspaces whose contents you control. Alternatively, open the mounted folder in another local editor.
3. Create `hello.py` in the top-level folder and save it with the single line `print("saved in VS Code")`.
4. Open a new **Shellie · atlas-01** terminal. Check that the prompt displays `researcher@atlas-01` for the default user. Run `python3 hello.py > output.txt` and open `output.txt` from Explorer. Refresh Explorer if another session created the file. The SSHFS mount reads the same data as SSH, Vim and MCP. A pending, unsaved editor buffer is private to the editor.
5. Close the editor and its terminals before running `npm run unmount -- atlas-01`. Remount before opening the workspace again, including after reboot. The mount helper refuses to hide local files in a nonempty directory.

Only commands in the Shellie SSH terminal are simulated. **Local VS Code tasks, extensions, Run buttons and other terminal profiles may execute code on your real computer.** This workflow uses the local editor and a mounted folder. The guest does not run a VS Code Server. Never open the instance data directory as the remote workspace or upload real secrets.

On another computer, enable the private network address in the panel first. Configure an SFTP client or IDE plugin with the displayed address, port, username, instance password and remote root (for example, `/home/researcher`). Check the host fingerprint under **SSH host key**. Use a separate SSH connection in the integrated terminal. On a Linux client with SSHFS, these commands illustrate the local-only endpoint. Use the displayed private address in both commands when connecting from another machine.

```sh
mkdir -p "$HOME/Shellie-atlas"
sshfs -p 38929 researcher@127.0.0.1:/home/researcher "$HOME/Shellie-atlas" -o direct_io,dir_cache=no,attr_timeout=0,entry_timeout=0,negative_timeout=0,sshfs_sync,noexec,nosuid,nodev
ssh -p 38929 researcher@127.0.0.1
```

Open the mounted folder in the editor. After closing it, run `fusermount3 -u "$HOME/Shellie-atlas"` on that client.

SFTP handles UTF-8 text, directories, offsets, appends, metadata and replacement by rename. Uploads are staged until close. Conflicting changes to a file during an upload cause the stale write to fail. Writes are limited to the guest home and guest `/tmp`. File modes are simulated metadata. The demo has a limit of 8,192 characters per file and 16 KiB for the complete saved state, including paths and metadata. Keep projects small. Binary files, symlinks, real training and native remote debugging are outside this workflow. See the [editor test report](reports/sftp-qa.md).

### GPU presets

Search the catalog by name, memory, family or workload. The comparison view lists all 12 models. Vera Rubin pairs a simulated Arm Vera CPU with Rubin GPUs. The B100 is a separate experimental Blackwell preset with an illustrative 192 GB memory setting. The listed hourly prices, driver and framework builds, resource usage and disk layout are simulation parameters.

Nominal specifications follow NVIDIA’s [Vera Rubin hardware reference](https://docs.nvidia.com/reference-architectures/vera-rubin-nvl72-ai-factory/system-hardware), [H200, B200 and B300 comparison](https://docs.nvidia.com/reference-architectures/hgx-ai-factory/components), [L40S](https://www.nvidia.com/en-us/data-center/l40s/), [L4](https://www.nvidia.com/en-us/data-center/l4/), [RTX PRO 6000](https://www.nvidia.com/en-us/products/workstations/professional-desktop-gpus/rtx-pro-6000/) and [RTX 5090](https://www.nvidia.com/en-us/geforce/graphics-cards/50-series/rtx-5090/) product pages. The Rubin preset uses a simulated CUDA 13.4 preview stack. [CUDA release notes](https://docs.nvidia.com/cuda/archive/13.4.2/cuda-toolkit-release-notes/index.html)

### Fast commands and editing

Tab completes commands and paths in the current virtual filesystem. For `cd` and `rmdir` it suggests only directories. Press Tab again to list ambiguous matches. Ctrl+C cancels a running request or clears the input line, sets `$?` to 130 and returns one prompt.

Pipelines such as `echo hello | tr a-z A-Z` translate simple ASCII ranges locally. Use `rmdir name` for an empty directory or `rm -r name` for its whole virtual subtree. Successful removal is silent. A nonempty directory passed to `rmdir` produces an error and remains intact.

In an interactive SSH terminal, Backspace and Ctrl-H erase the previous character. Ctrl-W erases a word. A plain, unrecognized command name prints a Bash-style error and sets `$?` to 127. Shellie checks its simulated command list, configured software, remembered installations and virtual PATH. If your image includes an additional tool, add its name and version to the profile's `software` before deployment. More complex commands can still use the model.

Simple commands such as `pwd`, `whoami`, `cd`, `ls -la`, `mkdir -p`, `touch`, `echo`, `printf`, `cat`, `head`, `tail`, `wc`, `nproc`, `free -h` and idle `nvidia-smi` skip inference. This also works with supported combinations of pipes, redirects, `;` and `&&`. Shellie evaluates these against the current virtual state on every call. A command that needs more complex shell syntax goes to the model as a whole.

In an interactive SSH session, try `vim notes.md` or `vi notes.md`. Press **i**, type some text, press **Esc**, and type **:wq** followed by **Enter**. Run `cat notes.md` to check the saved contents. Another option is to start the editor directly with `ssh -t -p PORT USER@HOST vim notes.md`.

| Vim-style keys | Action |
| --- | --- |
| `i`, `I`, `a`, `A`, `o`, `O` | Insert, append or open a line |
| Arrows, `h j k l`, `0`, `$`, `gg`, `G` | Move around the file |
| `Esc`, `x`, `dd`, `u` | Return to normal mode, delete a character or line, undo |
| `:w`, `:w filename`, `:wq`, `:x`, `:q`, `:q!` | Write, save under a name, save and exit, quit or discard changes |

This is a built-in editor with a subset of Vim commands. It requires an SSH PTY, accepts one simple filename without spaces, and uses no model tokens. Shell escapes, plugins and Vim configuration files are unsupported. A save checks for conflicting edits by other sessions. Saved files are immediately visible to MCP, the CLI and other SSH clients on the same machine.

### Simulate a training run

On a guest with at least two GPUs, run each command separately in a fresh virtual directory.

```sh
shellie-example train_lm.py
torchrun --standalone --nproc_per_node=2 train_lm.py --steps 3
torchrun --standalone --nproc_per_node=2 train_lm.py --steps 5 --resume
cat metrics.jsonl
cat checkpoint.json
```

The [bundled example](examples/train_lm.py) describes a 1.42B-parameter decoder with synthetic batches. For this exact script and launch format, the model supplies simulated losses. Shellie computes token totals and atomically saves the log and checkpoint. The virtual `checkpoint.pt` stores metadata only. No weights are trained. Starting without `--resume` replaces the example's previous outputs in that directory. See the [independent test report](reports/training-qa.md) for results, limits and checks.

### Try the automated live demo

```sh
npm run demo
```

The demo uses a temporary machine and an ephemeral SSH port. It starts an offline CPU model if needed, then runs these checks.

1. An MCP client asks simulated PyTorch for the GPU count and writes `trial-89` into `runs/notes.md`.
2. The MCP process stops. A real OpenSSH client reads the file from a fresh login.
3. A new MCP process resumes the earlier session. It checks `pwd; cat notes.md` and queries the GPU table.
4. The demo deletes its temporary machine and stops any model it started. It leaves a pre-existing model server alone.

Allow a few minutes for CPU inference. The last line on success is `Passed · GPU count, filesystem, SSH and MCP restart`.

## Use the standalone CLI without the panel

In one terminal, keep the model running.

```sh
npm run model
```

In another terminal, start SSH.

```sh
npm run ssh
```

In a third terminal, run an individual command or open an interactive session.

```sh
ssh -F .shellie/ssh_config shellie 'nvidia-smi --query-gpu=index,name,memory.total --format=csv,noheader'
ssh -F .shellie/ssh_config shellie
```

SSH listens only on `127.0.0.1:2222`. Shellie generates a dedicated client key and host key in the data directory. Its generated SSH configuration pins the host key and disables use of the local SSH agent. Keep this directory private. SFTP is available on the same port with the same key. Try `sftp -F .shellie/ssh_config shellie`. Use `exit` or Ctrl-D to leave the shell and Ctrl-C in each server terminal to stop it.

You can also call the same machine from the project directory without starting SSH.

```sh
node src/cli.js run 'mkdir -p runs && cd runs && echo hello > note.md'
node src/cli.js run 'pwd; cat note.md'
npm run inspect
```

`inspect` prints the saved profile, revision, virtual files, machine facts and named sessions. It does not invoke the model.

## Connect an MCP client

Register this stdio server in the client, replacing the path with the absolute path of your checkout. Run the server directly with Node so stdout only carries MCP messages.

```json
{
  "mcpServers": {
    "shellie": {
      "command": "node",
      "args": ["--disable-warning=ExperimentalWarning", "/absolute/path/to/Shellie/src/cli.js", "mcp"]
    }
  }
}
```

Call the `terminal` tool with arguments such as `{"command":"pwd","session":"experiment"}`. A response includes `simulated`, `stdout`, `stderr`, `exitCode`, `cwd` and the committed `revision`. A simulated command failure is a normal tool result with a nonzero exit code. A simulator failure is an MCP tool error. Set the client's tool timeout above 240 seconds for slow models.

For an MCP client with sampling support, add `"env":{"SHELLIE_AGENT":"sampling"}` to the server entry. That client supplies the model instead of the local server. Sampling sends the virtual machine snapshot, including file contents, to the client and potentially its model provider. When inference is needed, SSH and the CLI use the loopback model.

## Customize the machine

Copy the profile and edit the JSON. Use a fresh data directory for each distinct profile. Set the same variables for all processes intended to share a machine.

```sh
cp profiles/h100.json profiles/my-machine.json
# Edit profiles/my-machine.json before first use.
export SHELLIE_PROFILE="$PWD/profiles/my-machine.json"
export SHELLIE_DATA="$PWD/.shellie/my-machine"
npm run ssh
```

The SSH server prints the corresponding client command. Existing data directories keep their original profile to prevent accidental changes across restarts.

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `SHELLIE_PROFILE` | `profiles/h100.json` | Hardware, user, OS and software |
| `SHELLIE_DATA` | `.shellie` in this checkout | SQLite database and SSH material |
| `SHELLIE_SSH_PORT` | `2222` | Local SSH listener |
| `SHELLIE_MODEL_PORT` | `18473` | Local model listener |
| `SHELLIE_MODEL` | `shellie-local` | Model ID for an existing local server |
| `SHELLIE_AGENT` | `local` | Set to `sampling` for MCP client inference |

The launcher reads the two local paths from `.env`. Export other settings in your shell or MCP configuration. An existing server must support `POST /v1/chat/completions` with JSON Schema output. The demo also checks `GET /health`.

## Persistence and limitations

- SQLite stores a snapshot in `machine.sqlite` using Node's built-in SQLite module. It contains the virtual filesystem, machine facts such as installed packages or running jobs, and named working directories, variables and exit codes. There is no chat transcript. SSH logins get fresh shell variables and working directories. All clients share the files and machine facts.
- For general model-generated commands, Shellie sends the current snapshot to the agent. Shellie validates the reply and applies only the supported virtual edits. A revision check stops a stale response from overwriting a newer command. Retry a conflicting command. No model-generated path is opened on the host.
- The local command subset covers common options and literal paths. For other commands, including custom training scripts, the model can invent details, miss side effects or return unrealistic results.
- This is a small, single-user demo. The state limit is 16 KiB, files are limited to 8,192 characters, commands are limited to 4,096 characters, and a model turn has a 240-second deadline. A model's context limit may be reached earlier. Outside the built-in editor, interactive SSH is line-oriented. Other full-screen apps, binary transfers, streaming processes and true background execution are outside the demo.
- Use synthetic inputs. Anyone with the instance password or client key can change the shared virtual machine. Model output and saved files are untrusted data and may contain misleading instructions. Never paste credentials or use simulated results as evidence of actual computation.

## Tests

`npm test` uses controlled model replies, a real MCP stdio exchange, OpenSSH and SFTP on loopback. It needs no model. `npm run demo` separately checks the installed language model end to end.
