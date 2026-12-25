# Shellie 使用指南

[项目介绍](../README.zh-CN.md) · [English](setup.md) · [SSH](#ssh) · [VS Code](#vs-code) · [MCP](#mcp) · [模拟训练](#模拟训练) · [常见问题](#常见问题)

这份指南会带你创建一台模拟服务器，用 SSH 写入文件，在 VS Code 里编辑脚本，最后让智能体通过 MCP 读取结果。所有步骤都使用同一台实例。

## 快速开始

宿主机需要安装 **Node.js 22.18 或更高版本**、npm、Git 和 OpenSSH 客户端。默认配置在 CPU 上运行本地语言模型，无需真实 GPU。

### 1. 安装项目

请使用有仓库访问权限的 GitHub 账号，在宿主机上克隆项目。以下命令适用于首次安装。

```sh
git clone git@github.com:mikutyan4/Shellie.git
cd Shellie
npm ci --ignore-scripts
cp .env.example .env
```

只想先试试内置命令？安装依赖后运行 `node src/cli.js run 'hostname && nvidia-smi -L | wc -l'`，无需下载模型。这个命令使用独立实例 `atlas`，与下文通过控制台创建的 `atlas-01` 分开保存。

### 2. 配置本地模型

下载并解压适合你系统的 [llama.cpp](https://github.com/ggml-org/llama.cpp/releases/tag/b9682)，再下载一个经过指令微调的 GGUF 模型。我们测试时使用的是 [NVIDIA Nemotron 3 Nano 4B Q4_K_M](https://huggingface.co/nvidia/NVIDIA-Nemotron-3-Nano-4B-GGUF/blob/main/NVIDIA-Nemotron3-Nano-4B-Q4_K_M.gguf)。

编辑 `.env`，填入可执行文件和模型文件在宿主机上的**绝对路径**。下面是 Linux 环境下的示例。

```dotenv
SHELLIE_LLAMA_SERVER=/opt/llama.cpp/llama-server
SHELLIE_GGUF=/opt/models/NVIDIA-Nemotron3-Nano-4B-Q4_K_M.gguf
```

如果已经有兼容的本地推理服务，也可以[复用现有服务](reference.md#model-options)。默认模型端口为 `18473`。

### 3. 创建实例

在项目目录中启动控制台，并保持该进程运行。

```sh
npm run panel
```

1. 在宿主机浏览器中打开 [http://127.0.0.1:4173](http://127.0.0.1:4173)，点击右上角的 **中文**。浏览器会记住你的选择，点击 **English** 即可切回英文。
2. 在 **创建实例** 页面选择 GPU 型号、数量、CPU、内存、存储和系统镜像。首次使用默认配置时，实例名是 `atlas-01`，用户名是 `researcher`，配有 8 张模拟 H100。
3. 点击 **部署实例**。如果本地模型尚未启动，控制台会自动启动它。SSH 就绪后会弹出连接面板，之后也可以从 **实例 → 连接** 重新打开。

<p align="center">
  <a href="images/catalog-zh.png"><img src="images/catalog-zh.png" width="58%" alt="GPU 目录中的 12 种型号及其模拟价格"></a>
  <a href="images/connect-zh.png"><img src="images/connect-zh.png" width="40%" alt="连接面板中的示例 SSH 命令、隐藏的密码和各客户端配置入口"></a>
</p>

**请以你自己的连接面板为准。** `4173` 是网页端口。每个实例都有独立的 SSH 端口，SFTP 与 SSH 共用该端口。截图中的 `43991` 只用于演示。

## SSH

在 **连接** 面板点击 **复制 SSH 命令**，在宿主机上另开一个终端执行。截图里的示例命令如下。

```sh
ssh -p 43991 researcher@127.0.0.1
```

首次连接时，展开 **SSH 主机密钥**，核对指纹后再接受主机密钥。看到密码提示后，输入面板生成的 **实例密码**。不要输入个人密码或其他真实凭据。

登录后可以查看 GPU 数量，并在虚拟主目录下创建一个稍后要用的文件。

```console
researcher@atlas-01:~$ hostname
atlas-01
researcher@atlas-01:~$ nvidia-smi -L | wc -l
8
researcher@atlas-01:~$ echo hello | tr a-z A-Z > greeting.txt
researcher@atlas-01:~$ cat greeting.txt
HELLO
```

按 **Tab** 补全路径，用 **↑** 和 **↓** 调出历史命令。输入 `vim greeting.txt` 即可用内置编辑器修改文件，按 **i** 开始输入，按 **Esc** 后输入 `:wq` 并回车保存退出。输入 `exit` 断开 SSH。再次登录时，文件仍在虚拟主目录中。

<details>
<summary><strong>从其他电脑连接，或使用 SFTP 客户端</strong></summary>

在 **连接 → 网络访问** 中选择宿主机的内网 IP，点击 **应用**，再到同一可信网络中的另一台电脑上运行更新后的 SSH 命令。网页控制台仍仅限本机访问。停止实例或重启控制台后，内网访问会关闭。

在 **连接 → VS Code 与 SFTP** 中复制 SFTP 命令。SFTP 使用大写的 `-P`，例如 `sftp -P 43991 researcher@127.0.0.1`。其他编辑器也可以使用相同的主机地址、端口、用户名和密码，远程目录填 `/home/researcher`。从其他电脑连接时，请把示例中的回环地址换成面板显示的内网地址。

</details>

## VS Code

在**运行 Shellie 的 Linux 宿主机**上，工作区工具通过 SSHFS 挂载虚拟主目录，并为本地 VS Code 配置 SSH 终端。模拟服务器无法运行 Remote - SSH 所需的 VS Code Server。

1. 确认已安装 SSHFS、FUSE 3 和 `findmnt`。在 Ubuntu 或 Debian 上可运行 `sudo apt install sshfs fuse3 util-linux`。
2. 在项目目录中运行 **连接 → VS Code 与 SFTP** 里显示的挂载命令。请将 `atlas-01` 换成实际实例名。

   ```sh
   npm run mount -- atlas-01
   code .shellie/workspaces/atlas-01.code-workspace
   ```

   如果没有 `code` 命令，在 VS Code 中选择 **文件 → 从文件打开工作区…**，打开挂载命令输出的工作区文件。
3. 在资源管理器里查看刚才保存的 `greeting.txt`。在同一目录下新建 `hello.py`，输入下面这行代码并保存。

   ```python
   print("hello from VS Code")
   ```

4. 选择 **终端 → 新建终端**，使用 **Shellie · atlas-01** 配置。确认提示符中有 `researcher@atlas-01`，再执行下面的命令。

   ```sh
   python3 hello.py > result.txt
   cat result.txt
   ```

5. 在资源管理器中打开 `result.txt`，内容应为 `hello from VS Code`。必要时刷新文件列表。关闭工作区和相关终端后，在宿主机的项目目录中运行 `npm run unmount -- atlas-01` 卸载。

> [!WARNING]
> 只有 Shellie 的 SSH 终端会模拟命令。VS Code 的任务、扩展、运行按钮和其他本地终端可能在真实电脑上执行代码。只信任你能控制的工作区。

## MCP

通过模型上下文协议（MCP），智能体可以访问同一台实例。Shellie 通过标准输入输出（stdio）提供 `terminal` 工具。请在宿主机上运行 MCP 客户端，以便它访问实例数据库。

1. 打开 **实例 → 连接 → MCP 客户端配置**，点击 **复制 JSON**。
2. 将实例条目合并到客户端的 `mcpServers` 配置中。如果客户端格式不同，按其要求填写 `command`、`args` 和 `env`。务必保留 `SHELLIE_DATA` 和 `SHELLIE_PROFILE`，这样才能与 SSH 访问同一台实例。
3. 重新加载客户端，启用 `terminal` 工具。使用本地模型时，请保持控制台运行。

<details>
<summary><strong>查看 atlas-01 的 stdio 配置示例</strong></summary>

将所有 `/absolute/path/to/Shellie` 替换为项目的实际绝对路径。控制台生成的配置已自动填好这些路径和模型参数。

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

请智能体用以下参数调用 `terminal`。

```json
{
  "command": "hostname && nvidia-smi -L | wc -l",
  "session": "lab"
}
```

默认实例应返回 `"stdout": "atlas-01\n8\n"` 和 `"exitCode": 0`。完成 SSH 和 VS Code 的示例后，再让智能体读取两边创建的文件。

```json
{
  "command": "cat ~/greeting.txt ~/result.txt",
  "session": "lab"
}
```

预期输出如下。

```text
HELLO
hello from VS Code
```

返回值还包括 `simulated: true`、标准错误 `stderr`、当前目录 `cwd` 和版本号 `revision`。复用同一个 `session` 名称即可保留工作目录和变量。不同会话共享文件，各自维护终端状态。

## 模拟训练

选择至少配有两张 GPU 的实例，在虚拟主目录下新建一个空目录，进入该目录后逐条执行命令。

```sh
shellie-example train_lm.py
torchrun --standalone --nproc_per_node=2 train_lm.py --steps 3
```

退出 SSH，重新登录并回到刚才的目录。先查看检查点，再从第 3 步继续到第 5 步。

```sh
cat checkpoint.pt
torchrun --standalone --nproc_per_node=2 train_lm.py --steps 5 --resume
cat metrics.jsonl
wc -l metrics.jsonl
cat checkpoint.pt
```

日志应有 5 行，最后一步的累计 token 数为 5,120。再次执行相同的续训命令不会追加记录。[示例脚本](../examples/train_lm.py)的损失值由模型模拟，检查点只保存元数据，不包含实际权重。不加 `--resume` 会覆盖该目录中上次训练的输出。

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 部署时模型启动失败 | 检查 `.env` 中的两个绝对路径。如果没有正在运行的模型，可以单独执行 `npm run model` 查看启动错误。 |
| SSH 连接被拒绝 | 在 **实例** 页面确认状态为 **运行中**，重新复制连接命令。恢复实例时，原端口必须空闲。 |
| VS Code 目录为空 | 重启后需要重新挂载。请打开生成的工作区文件，并确认已保存编辑内容。 |
| MCP 显示的是 `atlas` | 客户端打开了独立实例。请重新复制控制台中 `atlas-01` 的 JSON 配置并重载客户端。 |
| 复杂命令超时 | 将 MCP 客户端的工具超时设为 240 秒以上。内置命令无需等待模型推理。 |

单个文件最多 **8,192 个字符**，实例的全部状态（含路径和元数据）最多 **16 KiB**。请勿公开 `.env` 或 `.shellie/`。模型输出可能有误，切勿把模拟结果当成真实硬件的性能数据。

运行 `npm test` 可在不加载模型的情况下执行回归测试。运行 `npm run demo` 可用本地模型验证 MCP、SSH 和重启后的文件一致性。更多配置见[英文技术参考](reference.md)。
