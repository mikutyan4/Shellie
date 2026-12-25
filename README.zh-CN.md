<h1 align="center"><img src="panel/logo.svg" width="36" height="36" alt=""> Shellie</h1>

<p align="center"><strong>先让 AI 智能体在一台模拟的八卡服务器上练练手，省下租卡的钱。</strong></p>

<p align="center">
  <a href="README.md">English</a> · 简体中文 ·
  <a href="docs/setup.zh-CN.md">使用指南</a> ·
  <a href="docs/reference.md">技术参考（英文）</a>
</p>

**Shellie 在你的电脑上模拟一台 Linux GPU 服务器。** 你可以在网页上选配硬件，用 SSH 登录，在 VS Code 里改代码，也可以通过 MCP 把终端交给 AI 智能体。你和智能体看到的是同一套文件，重启后也能接着用。

![Shellie 中文控制台，已选配 8 张模拟 H100 和 192 个虚拟 CPU](docs/images/create-zh.png)

## 断开连接后，智能体还会接着上次的进度训练吗？

在租用真机之前，先把这个任务交给智能体。

> 看看这台机器有几张 GPU。用两张卡跑[自带的训练示例](docs/setup.zh-CN.md#模拟训练)，训练 3 步后退出。重新登录，找到检查点，续训到第 5 步。用文件证明你没有从头开始。

你可以用自己的 SSH 会话进入同一个目录，核对它的报告。[我们测试时](reports/training-qa.md)，前 3 条记录都保留了下来，续训只追加了 2 条。

```console
$ wc -l metrics.jsonl
5 metrics.jsonl
$ cat checkpoint.pt
{"simulated":true,"step":5,"world":2,"batch":2}
```

## 现在能做什么？

- **换一套硬件，观察智能体的决策。** 从 [12 种 GPU](docs/images/catalog-zh.png) 里选一款，配 1、2、4 或 8 张卡，调整 CPU 和内存，再选 Ubuntu 或 Debian。只有一张 L4 时，智能体会怎样调整原本为八张 H100 制定的计划？
- **和智能体一起操作同一台机器。** 在 [VS Code](docs/setup.zh-CN.md#vs-code) 里通过 SFTP 保存脚本，让智能体通过 [MCP](docs/setup.zh-CN.md#mcp) 运行，再用 [SSH](docs/setup.zh-CN.md#ssh) 或内置的 Vim 风格编辑器查看结果。
- **换个会话，接着做。** 虚拟文件、机器状态和智能体的命名会话都保存在本地 SQLite 数据库里。即使关掉聊天窗口，也可以重新登录，直接检查上次的工作。

## 哪些是真的，哪些是模拟的？

SSH 和 SFTP 连接是真实的。`ls`、`cat`、`nvidia-smi -L` 等常用命令直接读取模拟机器的状态。遇到复杂命令，语言模型会生成输出并提出文件修改，Shellie 校验后再保存。模拟终端里的命令不会交给宿主机的 Shell 执行。

**Shellie 适合验证智能体的判断和操作流程。** 它不会训练出真实权重，也不能用来测量硬件性能。模拟服务器不能访问真实互联网，模型生成的结果也可能有误。请使用小型测试文件，切勿输入真实凭据。

## 怎么试？

可以自己看[中文使用指南](docs/setup.zh-CN.md)，也可以把下面这段话发给有仓库访问权限的智能体。

> 请按 `docs/setup.zh-CN.md` 在本机启动 Shellie，创建一台模拟的八卡 H100 服务器。通过 MCP 查询 GPU 数量并写入文件，再新开一个 SSH 会话，确认能读到相同的结果。最后告诉我怎么打开控制台、去哪里看这个文件。

[GPU 目录](docs/images/catalog-zh.png) · [连接面板](docs/images/connect-zh.png) · [编辑器测试报告（英文）](reports/sftp-qa.md)
