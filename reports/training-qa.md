# Shellie test report

**The revised simulation passed the SSH training and resume checks.** An independent agent connected to a disposable guest with two simulated H100s. It knew this was a simulation. The test checked the consistency of Shellie's responses and stored files. No training ran on physical GPUs, and no model weights were created.

## What went wrong

The first three-step command returned success but printed only step 1. Its 2,016 tokens disagreed with the 1,024 implied by the batch settings. It reported a zero loss. The guest returned an empty metrics log and different checkpoint totals of 2,048 and 20,480 across sessions. Resume printed step 1 again. The underlying SQLite snapshot contained none of the claimed artifacts. Multi-file listings and file sizes also disagreed with the output.

## What changed

For the unmodified [PyTorch example](../examples/train_lm.py), Shellie now asks the local model for one simulated loss per new step. It validates that list, computes the cumulative tokens, and writes the console records, complete metrics log and checkpoint metadata in one transaction. Resume checks the configuration and saved records. File inspection uses the virtual filesystem directly. Custom training scripts still use general model simulation and can behave inconsistently.

## Independent retest

The example describes a causal decoder with approximately 1.42 billion parameters, 24 layers, 16 heads and a hidden width of 2,048. Each synthetic step covers two workers × two sequences per worker × 256 predicted tokens. These loss values are generated examples and cannot establish learning or hardware performance.

| Phase | Step | Cumulative tokens | Simulated loss |
| --- | ---: | ---: | ---: |
| Initial | 1 | 1,024 | 12.0001 |
| Initial | 2 | 2,048 | 12.0003 |
| Initial | 3 | 3,072 | 12.0002 |
| Resume | 4 | 4,096 | 12.0003 |
| Resume | 5 | 5,120 | 12.0004 |

Fresh SSH sessions returned the same rows as the command output. The agent repeated the resume at step 5 and saw no additional output or duplicate records. After a server restart, another SSH check verified that the files were byte-for-byte unchanged. The saved [metrics log](simulated-metrics.jsonl) was 225 bytes. The 45-byte checkpoint summary matched the last row. The 48-byte simulated checkpoint contained only the step, worker count, batch size and simulation flag.

## Reproduce in Shellie

Use a fresh virtual directory on an instance with at least two GPUs. Run each line separately in the simulated SSH shell. The generated losses can vary.

```sh
mkdir training-test
cd training-test
shellie-example train_lm.py
torchrun --standalone --nproc_per_node=2 train_lm.py --steps 3
cat metrics.jsonl
cat checkpoint.json
torchrun --standalone --nproc_per_node=2 train_lm.py --steps 5 --resume
torchrun --standalone --nproc_per_node=2 train_lm.py --steps 5 --resume
wc -l metrics.jsonl
tail -n 1 metrics.jsonl
cat checkpoint.json
stat -c "%n %s" metrics.jsonl checkpoint.pt checkpoint.json
```

If you reconnect during this sequence, use `cd training-test` again. The run supports 1–64 total steps and a per-worker batch of 1–8 via `--batch-size`. A new run without `--resume` replaces this example's output files.

## Interactive terminal checks

The OpenSSH PTY test created, saved, reopened and modified a virtual file, checked the unsaved-change warning and verified that discarding changes preserved the prior contents. A separate 50-command latency test used a single loopback SSH connection, with five rounds of ten commands including `hello`, `ls`, `pwd`, file reads and writes, and a GPU count. From command submission to the next prompt, median latency was 20.25 ms and the 95th percentile was 22.13 ms. The model call count was zero. These measurements exclude SSH setup, remote network delay and commands that require inference.
