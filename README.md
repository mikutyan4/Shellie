<h1 align="center"><img src="panel/logo.svg" width="36" height="36" alt=""> Shellie</h1>

<p align="center"><strong>Your laptop now has eight H100s. Please don’t open it to check.</strong></p>

<p align="center">
  English · <a href="README.zh-CN.md">简体中文</a> ·
  <a href="docs/setup.md">Setup guide</a> ·
  <a href="docs/reference.md">Reference</a> ·
  <a href="LICENSE">MIT license</a>
</p>

**Shellie simulates a Linux GPU server on your computer.** Pick some wildly irresponsible hardware in the web panel, hand your AI agent a terminal through MCP, and SSH in to see what it’s up to. You can both edit the same files, and they survive a restart.

![Shellie simulation with eight H100s and 192 virtual CPUs](docs/images/create.png)

## Things to do with an imaginary hardware budget

- **Run your most demanding workload.** Pick eight H100s from the [GPU catalog](docs/images/catalog.png). Open [VS Code](docs/setup.md#vs-code). Write `print("hello")`. Take a moment to appreciate the headroom.
- **Announce budget cuts.** Give your agent the same job on a single L4. See if it checks the hardware before launching eight workers.
- **Ask for receipts.** Let your agent work through [MCP](docs/setup.md#mcp), then inspect its files over [SSH](docs/setup.md#ssh) or SFTP. SQLite remembers what happened to `final_final_v3.py`, even if the chat doesn’t.

## What did Codex just train?

Watch Codex CLI use Shellie over MCP to run five training steps on two simulated GPUs, then open `checkpoint.pt` to see what it saved.

![30-second Codex CLI recording showing simulated training losses and the contents of checkpoint.pt](docs/images/codex-shellie-highlights.gif)

*A **48-byte checkpoint**. Our secret to model compression? We left out the model.*

## “I successfully resumed training.”

Lovely. From which step?

Give your agent this little test on a simulated machine with at least two GPUs.

> Run the [bundled training example](docs/reference.md#simulate-a-training-run) on two GPUs for three steps. Log out, reconnect, and resume through step five. Show me that the first three log entries survived.

In [our run](reports/training-qa.md), the agent kept the original three entries and appended two. Here’s what we saw from a fresh SSH session in the training directory.

```console
$ wc -l metrics.jsonl
5 metrics.jsonl
$ cat checkpoint.pt
{"simulated":true,"step":5,"world":2,"batch":2}
```

Yes, that’s the entire checkpoint. It fits in a tweet.

## So what’s real?

The SSH and SFTP connections are real. Shellie handles common commands like `ls`, `cat`, and `nvidia-smi -L` directly. For more complex commands, a language model generates the output and proposes changes to the virtual machine. Shellie checks those changes before saving them. Guest commands never run in your host shell.

**The GPUs, training runs, and hourly prices are simulated.** No weights get trained, the guest has no internet access, and model output can be wrong. Please keep secrets out of the guest and Shellie benchmarks out of your paper.

## I’d like to order eight of nothing

[Set it up yourself](docs/setup.md) or give an agent with access to this repo the following prompt.

> Follow `docs/setup.md` to start Shellie on localhost. Create a simulated instance with eight H100s. Use MCP to write the GPU count to a file, then verify it from a fresh SSH login. Show me how to open the panel and inspect the file.

[GPU catalog](docs/images/catalog.png) · [Connection panel](docs/images/connect.png) · [Editor test report](reports/sftp-qa.md)
