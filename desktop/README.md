# 桌面版（规划中）

网页端稳定后再做。方案参考 deepseek-harness 的 Electron 壳：主进程以子进程启动 `crab serve`（随机端口 + 令牌），窗口加载本地 web 资源，令牌通过 preload 注入；macOS 打包签名、托盘常驻（便于前台应用采样与定时任务）。
