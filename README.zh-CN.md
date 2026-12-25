<h1 align="center"><img src="panel/logo.svg" width="36" height="36" alt=""> Shellie</h1>

<p align="center"><strong>恭喜，你的笔记本现在有八张 H100 了。别拆机，容易穿帮。</strong></p>

<p align="center">
  <a href="README.md">English</a> · 简体中文 ·
  <a href="docs/setup.zh-CN.md">使用指南</a> ·
  <a href="docs/reference.md">技术参考（英文）</a> ·
  <a href="LICENSE">MIT 许可证</a>
</p>

**Shellie 在你的电脑上模拟一台 Linux GPU 服务器。** 打开网页，挑一套平时只敢放进购物车的配置，通过 MCP 把终端交给 AI 智能体，再用 SSH 登录，看看它到底在忙什么。你俩操作的是同一套文件，重启后也能接着用。

![Shellie 模拟控制台，已选配 8 张模拟 H100 和 192 个虚拟 CPU](docs/images/create-zh.png)

## 经费充足，建议乱花

- **先跑个大项目。** 在 [GPU 目录](docs/images/catalog-zh.png)里选好 H100，一口气上八张。打开 [VS Code](docs/setup.zh-CN.md#vs-code)，郑重地写下 `print("hello")`。显存应该够了。
- **然后通知它，经费砍了。** 换一台只有一张 L4 的机器，把同一个任务交给智能体。看看它会先查一下配置，还是上来就开八个训练进程。
- **最后突击检查。** 智能体通过 [MCP](docs/setup.zh-CN.md#mcp) 干活，你用 [SSH](docs/setup.zh-CN.md#ssh) 或 SFTP 查岗。就算聊天记录没了，SQLite 里还留着那个叫 `最终版_真的最终版_v3.py` 的文件。

## Codex 到底练出了个啥？

这段录屏里，Codex CLI 通过 MCP 调用 Shellie，用两张模拟 GPU 跑了 5 步训练，然后打开 `checkpoint.pt` 验货。

![30 秒 Codex CLI 录屏，展示模拟训练每一步的损失值和 checkpoint.pt 的内容](docs/images/codex-shellie-highlights.gif)

*检查点只有 **48 字节**。模型压缩的秘诀？把模型也省了。*

## “已成功恢复训练。”

好，从第几步恢复的？

找一台至少配了两张模拟 GPU 的实例，把这个小任务交给智能体。

> 用两张卡跑[自带的训练示例](docs/setup.zh-CN.md#模拟训练)，训练 3 步后退出。重新登录，从检查点续训到第 5 步。证明前 3 条日志还在。

[我们试了一遍](reports/training-qa.md)，前 3 条记录都在，续训只追加了 2 条。新开一个 SSH 会话，回到训练目录，就能看到这些结果。

```console
$ wc -l metrics.jsonl
5 metrics.jsonl
$ cat checkpoint.pt
{"simulated":true,"step":5,"world":2,"batch":2}
```

对，检查点就这么大。发微信都不用选“发送文件”。

## 到底哪部分是真的？

SSH 和 SFTP 连接是真的。`ls`、`cat`、`nvidia-smi -L` 这类常用命令由 Shellie 直接处理。碰到复杂命令，语言模型负责生成输出、提出对虚拟机器的修改，Shellie 校验后再保存。模拟终端里的命令不会交给宿主机的 Shell 执行。

**GPU、训练过程和计费都是模拟的。** 这里练不出真实模型权重，模拟服务器也不能访问互联网。模型有时会一本正经地胡说八道。请别往终端里贴真实密钥，也别把跑分写进论文。

## 老板，来八张

可以自己看[中文使用指南](docs/setup.zh-CN.md)，也可以把下面这段话发给有仓库访问权限的智能体。

> 请按 `docs/setup.zh-CN.md` 在本机启动 Shellie，创建一台配有八张模拟 H100 的实例。通过 MCP 查询 GPU 数量并写入文件，再新开一个 SSH 会话，确认能读到相同的结果。最后告诉我怎么打开控制台、去哪里看这个文件。

[GPU 目录](docs/images/catalog-zh.png) · [连接面板](docs/images/connect-zh.png) · [编辑器测试报告（英文）](reports/sftp-qa.md)
