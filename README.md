<h1 align="center"><img src="panel/logo.svg" width="36" height="36" alt=""> Shellie</h1>

<p align="center"><strong>Give your AI agent an eight-GPU server to practice on, without renting one.</strong></p>

<p align="center">
  English · <a href="README.zh-CN.md">简体中文</a> ·
  <a href="docs/setup.md">Setup guide</a> ·
  <a href="docs/reference.md">Reference</a>
</p>

**Shellie simulates a Linux GPU server on your computer.** Choose the hardware in a web panel, connect over SSH, edit files in VS Code, or give an agent a terminal through MCP. Everyone sees the same files, even after a restart.

![Shellie configured with eight simulated H100 GPUs and 192 vCPUs](docs/images/create.png)

## Can your agent pick up where it left off?

Before you give an agent access to a rented server, give it this task.

> Check how many GPUs are available. Use two of them to run the [bundled training example](docs/reference.md#simulate-a-training-run) for three steps. Log out, reconnect, and resume from the checkpoint through step five. Show me evidence you didn’t start over.

You can check its report from your own SSH session in the same directory. [In our test](reports/training-qa.md), the first three records survived and the resumed run appended two.

```console
$ wc -l metrics.jsonl
5 metrics.jsonl
$ cat checkpoint.pt
{"simulated":true,"step":5,"world":2,"batch":2}
```

## What works today

- **Change the machine.** Pick 1, 2, 4, or 8 GPUs from [12 presets](docs/images/catalog.png), adjust CPU and memory, and choose Ubuntu or Debian. Compare how your agent plans a job on one L4 versus eight H100s.
- **Work alongside your agent.** Save a script in [VS Code over SFTP](docs/setup.md#vs-code), ask the agent to run it through [MCP](docs/setup.md#mcp), then inspect the output in [SSH](docs/setup.md#ssh) or the built-in Vim-style editor.
- **Pick up where you left off.** SQLite stores the virtual files, machine state, and named agent sessions. Close the chat, start a new one, and check the results directly.

## What’s simulated?

The SSH and SFTP connections are real. Shellie answers common commands such as `ls`, `cat`, and `nvidia-smi -L` directly from the saved machine. For more complex commands, a language model proposes output and file changes that Shellie validates before saving. Guest commands never run in a host shell.

**Use Shellie to test decisions and workflows.** It cannot train weights, benchmark hardware, or access the internet from the guest. Model output can be wrong. Keep files small and use synthetic data.

## Try it

[Set up Shellie](docs/setup.md) yourself, or give an agent with access to this repository the following prompt.

> Follow `docs/setup.md` to start Shellie on localhost. Create a simulated eight-H100 instance, connect through MCP, and write the GPU count to a file. Verify it from a fresh SSH login. Tell me how to open the panel and inspect the file.

[GPU catalog](docs/images/catalog.png) · [Connection panel](docs/images/connect.png) · [Editor test report](reports/sftp-qa.md)
