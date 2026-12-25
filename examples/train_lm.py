"""Shellie guest fixture. Two-way DDP, synthetic next-token prediction, no downloads."""
import argparse
import json
import os
from pathlib import Path

import torch
import torch.distributed as dist
from torch import nn
from torch.nn.parallel import DistributedDataParallel

parser = argparse.ArgumentParser()
parser.add_argument("--steps", type=int, required=True)
parser.add_argument("--batch-size", type=int, default=2)
parser.add_argument("--resume", action="store_true")
args = parser.parse_args()

rank = int(os.environ["LOCAL_RANK"])
world = int(os.environ["WORLD_SIZE"])
torch.cuda.set_device(rank)
dist.init_process_group("nccl")
torch.manual_seed(42)
length, width, vocab = 256, 2048, 50304


class Decoder(nn.Module):
    def __init__(self):
        super().__init__()
        self.embed = nn.Embedding(vocab, width)
        self.pos = nn.Parameter(torch.randn(length, width) * 0.02)
        self.blocks = nn.ModuleList(
            nn.TransformerEncoderLayer(width, 16, 8192, 0.0, "gelu", batch_first=True, norm_first=True)
            for _ in range(24)
        )
        self.norm = nn.LayerNorm(width)
        self.head = nn.Linear(width, vocab, bias=False)

    def forward(self, x):
        h = self.embed(x) + self.pos
        mask = nn.Transformer.generate_square_subsequent_mask(length, device=x.device)
        for block in self.blocks:
            h = block(h, src_mask=mask, is_causal=True)
        return self.head(self.norm(h))


model = DistributedDataParallel(Decoder().cuda(), device_ids=[rank])
opt = torch.optim.AdamW(model.parameters(), lr=0.00005)
start = 0
if args.resume:
    state = torch.load("checkpoint.pt", map_location="cpu", weights_only=True)
    if (world, args.batch_size) != (state["world"], state["batch"]):
        raise ValueError("checkpoint configuration mismatch")
    model.module.load_state_dict(state["model"])
    opt.load_state_dict(state["optimizer"])
    start = state["step"]

for step in range(start + 1, args.steps + 1):
    torch.manual_seed(step * world + rank)
    offsets = torch.randint(vocab, (args.batch_size, 1), device="cuda")
    tokens = (offsets + torch.arange(length + 1, device="cuda")) % vocab
    opt.zero_grad(set_to_none=True)
    with torch.autocast("cuda", dtype=torch.bfloat16):
        logits = model(tokens[:, :-1])
        loss = nn.functional.cross_entropy(logits.flatten(0, 1), tokens[:, 1:].flatten())
    loss.backward()
    opt.step()
    dist.all_reduce(loss.detach(), op=dist.ReduceOp.AVG)
    if rank == 0:
        row = dict(step=step, tokens=step * world * args.batch_size * length, loss=round(loss.item(), 4))
        line = json.dumps(row)
        print(line, flush=True)
        with open("metrics.jsonl", "w" if step == 1 else "a") as log:
            print(line, file=log)
        torch.save(dict(step=step, world=world, batch=args.batch_size, model=model.module.state_dict(),
                        optimizer=opt.state_dict()), "checkpoint.pt")
        Path("checkpoint.json").write_text(line + "\n")
    dist.barrier()
dist.destroy_process_group()
