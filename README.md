<h1 align="center"><img src="panel/logo.svg" width="36" height="36" alt=""> Shellie</h1>

<p align="center"><strong>A simulated GPU server for your terminal, editor, and AI agent.</strong></p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#ssh">SSH</a> ·
  <a href="#vs-code">VS Code</a> ·
  <a href="#mcp">MCP</a> ·
  <a href="#troubleshooting">Troubleshooting</a> ·
  <a href="docs/reference.md">Reference</a>
</p>

![Shellie's Create instance panel with eight H100s, 192 vCPUs, and Ubuntu selected](docs/images/create.png)

Configure a Linux machine with eight simulated H100s, edit a Python script in VS Code, and run it over SSH. An agent connected through MCP can read the result even after a restart. Shellie saves the hardware profile, virtual files, and named sessions in SQLite.

**What runs locally?** The panel, SSH and SFTP servers, and MCP tool are real. Shellie handles common commands directly and asks a language model to simulate more complex ones. Guest commands never run in a host shell. The GPUs, prices, network activity, and training results are simulated. No GPU rental or cloud account is required.

## Quick start

You'll need **Node.js 22.18 or newer**, npm, Git, and an OpenSSH client. The default setup runs a local language model on the CPU. To try built-in commands without downloading a model, start with the [standalone CLI](docs/reference.md#standalone-cli).

### 1. Install Shellie

Clone the repository using a GitHub account with access. Run the setup commands on the computer that will host Shellie.

```sh
git clone git@github.com:mikutyan4/Shellie.git
cd Shellie
npm ci --ignore-scripts
cp .env.example .env
```

### 2. Point Shellie at a local model

Download and extract a [llama.cpp release](https://github.com/ggml-org/llama.cpp/releases/tag/b9682) for your system and download an instruction-tuned GGUF model. The demo was tested with [NVIDIA Nemotron 3 Nano 4B Q4_K_M](https://huggingface.co/nvidia/NVIDIA-Nemotron-3-Nano-4B-GGUF/blob/main/NVIDIA-Nemotron3-Nano-4B-Q4_K_M.gguf).

Edit `.env` to use the **absolute paths** to the extracted executable and the downloaded model file. For example, a Linux installation might use the following paths.

```dotenv
SHELLIE_LLAMA_SERVER=/opt/llama.cpp/llama-server
SHELLIE_GGUF=/opt/models/NVIDIA-Nemotron3-Nano-4B-Q4_K_M.gguf
```

Already running a compatible server on loopback? See [model options](docs/reference.md#model-options) to reuse it.

### 3. Deploy your first instance

```sh
npm run panel
```

1. Open [**http://127.0.0.1:4173**](http://127.0.0.1:4173) on the host. Keep the panel process running.
2. In **Create instance**, keep the defaults to follow this guide, or choose a GPU, quantity, CPU, RAM, storage, and Linux image. The defaults create `atlas-01` with eight H100s and the user `researcher`.
3. Choose **Deploy instance**. The first deployment starts the local model if needed. The **Connect** dialog opens when SSH is ready. Reopen it anytime under **Instances → Connect**.

<p align="center">
  <a href="docs/images/catalog.png"><img src="docs/images/catalog.png" width="58%" alt="GPU catalog showing all 12 presets and their simulated hourly rates"></a>
  <a href="docs/images/connect.png"><img src="docs/images/connect.png" width="39%" alt="Connect dialog with a sample SSH command, masked password, and expandable VS Code, host key, and MCP settings"></a>
</p>

**Use the port shown in your own Connect dialog.** Port `4173` serves the web panel. Each instance gets its own SSH port, shared with SFTP. The screenshots use a temporary instance on port `45433`.

## SSH

In **Connect**, choose **Copy SSH command** and run it in a new terminal on the host. The example below matches the screenshot.

```sh
ssh -p 45433 researcher@127.0.0.1
```

On first login, compare the fingerprint with **Connect → SSH host key** before accepting it. Enter the generated **Instance password** when prompted. Never enter a personal password or real credentials in the guest.

Try these commands at the Shellie prompt. They check the GPU count, write a greeting, and read it back.

```console
researcher@atlas-01:~$ hostname
atlas-01
researcher@atlas-01:~$ nvidia-smi -L | wc -l
8
researcher@atlas-01:~$ echo hello | tr a-z A-Z > greeting.txt
researcher@atlas-01:~$ cat greeting.txt
HELLO
```

Use **Tab** to complete a path, **↑** and **↓** for history, or `vim greeting.txt` to [edit in the terminal](docs/reference.md#terminal-and-vim). Type `exit` to disconnect. A new login starts in your virtual home with your saved files.

<details>
<summary><strong>Connecting from another computer or an SFTP client</strong></summary>

Under **Connect → Network access**, select a private address on the host and choose **Apply**. Copy the updated command to a computer on the same trusted network. The web panel stays on loopback. Restarting the panel or stopping the instance resets LAN access.

For SFTP, copy the command under **Connect → VS Code &amp; SFTP**. SFTP uses an uppercase `-P`. For example, on the host you could run `sftp -P 45433 researcher@127.0.0.1`. Other editors can use the same host, port, username, password, and remote folder `/home/researcher`. See [network access and SFTP](docs/reference.md#network-access-and-sftp) for a manual mount.

</details>

## VS Code

On the **Linux host running Shellie**, the workspace helper mounts the guest home over SSHFS and creates a VS Code terminal profile that connects over SSH. This works with a local VS Code installation. The simulated guest cannot run the VS Code Remote - SSH server.

1. Install SSHFS, FUSE 3, and `findmnt` if needed. On Ubuntu or Debian, run `sudo apt install sshfs fuse3 util-linux`.
2. In the Shellie checkout, run the mount command from **Connect → VS Code & SFTP**. Replace `atlas-01` with your instance name.

   ```sh
   npm run mount -- atlas-01
   code .shellie/workspaces/atlas-01.code-workspace
   ```

   If the `code` command is unavailable, choose **File → Open Workspace from File…** in VS Code and select the path printed by the helper.
3. In Explorer, open `greeting.txt` if you followed the SSH example. Create `hello.py` at the top level and save this line.

   ```python
   print("hello from VS Code")
   ```

4. Open **Terminal → New Terminal** and select **Shellie · atlas-01**. Check for the `researcher@atlas-01` prompt before running the script.

   ```sh
   python3 hello.py > result.txt
   cat result.txt
   ```

5. Open `result.txt` in Explorer. It should contain `hello from VS Code`. Refresh Explorer if needed. After closing the workspace and its terminals, run `npm run unmount -- atlas-01` from the host checkout.

> [!WARNING]
> Only the Shellie SSH terminal simulates commands. VS Code tasks, extensions, Run buttons, and local terminals can execute code on your computer. Only trust workspaces you control.

## MCP

An agent can use the same instance through the Model Context Protocol. Shellie exposes one tool, **`terminal`**, over stdio. Run the MCP client on the host so it can open the instance database.

1. Open **Instances → Connect → MCP client configuration → Copy JSON**.
2. Merge the instance entry into your client's `mcpServers` configuration. For clients with a different format, transfer the generated `command`, `args`, and `env` values. **Keep both `SHELLIE_DATA` and `SHELLIE_PROFILE`** so the agent sees the panel instance.
3. Reload the client and enable the `terminal` tool. Keep the panel running for local model access.

<details>
<summary><strong>Example stdio configuration for atlas-01</strong></summary>

Replace `/absolute/path/to/Shellie` throughout. The panel fills in these paths and your model settings automatically.

```json
{
  "mcpServers": {
    "atlas-01": {
      "command": "node",
      "args": ["/absolute/path/to/Shellie/src/cli.js", "mcp"],
      "env": {
        "SHELLIE_DATA": "/absolute/path/to/Shellie/.shellie/instances/atlas-01",
        "SHELLIE_PROFILE": "/absolute/path/to/Shellie/.shellie/instances/atlas-01/profile.json",
        "SHELLIE_MODEL_PORT": "18473",
        "SHELLIE_MODEL": "shellie-local"
      }
    }
  }
}
```

</details>

Ask the agent to call `terminal` with these arguments.

```json
{
  "command": "hostname && nvidia-smi -L | wc -l",
  "session": "lab"
}
```

With the default panel instance, `stdout` is `"atlas-01\n8\n"` and `exitCode` is `0`. To check that all three clients share files, run a second call after the SSH and VS Code examples.

```json
{
  "command": "cat ~/greeting.txt ~/result.txt",
  "session": "lab"
}
```

```text
HELLO
hello from VS Code
```

The result also includes `simulated: true`, `stderr`, `cwd`, and a committed `revision`. Reuse a session name to keep its working directory and variables across calls. Other sessions share the files but have their own shell state.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Deployment fails while starting the model | Check both absolute paths in `.env`. Run `npm run model` separately to see startup errors if no model is already running. |
| SSH refuses the connection | Under **Instances**, check that the instance is **Running** and copy its current SSH command. A saved port must be free when resuming an instance. |
| VS Code shows an empty folder | Mount the instance again after reboot, open the generated workspace, and save any pending edits. |
| MCP reports `atlas` instead of `atlas-01` | The client opened the standalone machine. Recopy the instance JSON and reload the client. |
| A model-backed command times out | Set the MCP client timeout above 240 seconds. Built-in commands work without waiting for inference. |

## Limits and further reading

Shellie is a single-user simulator for small, synthetic projects. Each file is limited to **8,192 characters** and the entire saved state to **16 KiB**, including paths and metadata. Model-generated output can be inaccurate. Keep `.env` and `.shellie/` private, and keep secrets out of the guest.

- [Reference](docs/reference.md) · Profiles, environment variables, model options, storage, and security
- [Simulate a training run](docs/reference.md#simulate-a-training-run) · Write metrics, inspect a checkpoint, and resume
- [Tests and live demo](docs/reference.md#tests-and-live-demo) · Run `npm test` without a model or `npm run demo` with one
- [VS Code and SFTP test report](reports/sftp-qa.md) · [Training and resume test report](reports/training-qa.md)
