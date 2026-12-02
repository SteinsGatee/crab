# 在 Codespaces 里运行 Crab

codespace 启动后，Crab 会自动在后台运行。

1. **配置模型密钥**（三选一）：在终端执行 `./bin/crab secrets set OPENAI_API_KEY`，或在 GitHub → Settings → Codespaces → Secrets 中添加 `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `DEEPSEEK_API_KEY` 并授权给本仓库（之后新建的 codespace 自动生效）。
2. **打开工作台**：终端执行 `cat ~/crab-url.txt`，点开链接（带访问令牌）。
3. 在工作台输入需求、拖入文件即可。也可以用命令行：`./bin/crab task run "把这份明细做成复盘报告" --file examples/acceptance/q4-sales.csv`。

说明：
- 转发端口默认是**私有**的，只有你（codespace 所有者）登录 GitHub 后能访问；不要把端口改成公开。
- 沙箱：Linux 下用 bubblewrap；若容器不允许非特权命名空间，Crab 会提示并降级运行。数据在 `~/.crab/`，删除 codespace 即清空。
- 重启服务：`bash .devcontainer/start.sh`；日志：`~/.crab/logs/server.log`。
